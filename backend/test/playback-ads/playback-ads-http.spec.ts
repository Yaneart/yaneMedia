import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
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
      useValue: new ConfigService({ FRONTEND_ORIGIN: 'http://localhost:5173' }),
    },
  ],
  exports: [ConfigService],
})
class TestConfigModule {}

describe('playback ads HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  let saved: PlaybackAdSettingsDto | undefined;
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
    const module = await Test.createTestingModule({ imports: [PlaybackAdsModule] })
      .overrideModule(AppConfigModule)
      .useModule(TestConfigModule)
      .overrideProvider(AuthRepository)
      .useValue({ findUserBySessionHash })
      .overrideProvider(DatabaseService)
      .useValue({
        db: {
          select: () => ({ from: () => ({ limit: () => (saved ? [saved] : []) }) }),
          insert: () => ({
            values: () => ({
              onConflictDoUpdate: ({ set }: { set: PlaybackAdSettingsDto }) => {
                saved = set;
              },
            }),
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
    authorize('admin');
  });

  afterAll(async () => app?.close());

  function authorize(role: 'user' | 'admin') {
    findUserBySessionHash.mockReset().mockResolvedValue({
      id: 'test-account',
      role,
      displayName: 'Viewer',
      email: 'viewer@example.com',
      createdAt: new Date(),
    });
  }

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
