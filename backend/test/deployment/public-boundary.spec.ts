import { join } from 'node:path';
import ts from 'typescript';
import { Test } from '@nestjs/testing';
import { HealthModule } from '../../src/health/health.module';
import { ApiResponseInterceptor } from '../../src/platform/http/api-response/api-response.interceptor';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../../src/app.module';
import { RoomsModule } from '../../src/rooms/rooms.module';
import { TorrentDiscoveryModule } from '../../src/torrent/torrent-discovery.module';

describe('API build and runtime boundary', () => {
  it('registers rooms and metadata discovery', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule)).toEqual(
      expect.arrayContaining([RoomsModule, TorrentDiscoveryModule, HealthModule]),
    );
  });

  it('builds the API without media workers or historical session tables', () => {
    const root = join(__dirname, '../..');
    const config = ts.readConfigFile(join(root, 'tsconfig.build.json'), (file) =>
      ts.sys.readFile(file),
    );
    expect(config.error).toBeUndefined();
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    expect(parsed.errors).toEqual([]);
    const program = ts.createProgram(parsed.fileNames, parsed.options);
    const sources = program
      .getSourceFiles()
      .filter((source) =>
        source.fileName.replaceAll('\\', '/').startsWith(`${root.replaceAll('\\', '/')}/src/`),
      );
    const names = sources.map((source) => source.fileName.replaceAll('\\', '/'));
    expect(names.some((name) => name.endsWith('/main.ts'))).toBe(true);
    expect(names.some((name) => name.endsWith('/auth/auth.repository.ts'))).toBe(true);
    expect(names.some((name) => name.endsWith('/torrent/torrent-discovery.controller.ts'))).toBe(
      true,
    );
    expect(names.some((name) => name.endsWith('/scripts/sync-editorial-catalog.ts'))).toBe(true);
    expect(names.some((name) => name.endsWith('/database/legacy-torrent.schema.ts'))).toBe(false);
    expect(sources.filter((source) => /(?:node:)?child_process/.test(source.text))).toEqual([]);
  });

  it('serves both readiness contracts without constructing engine or worker providers', async () => {
    const module = await Test.createTestingModule({ imports: [HealthModule] }).compile();
    const app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    await app.listen(0, '127.0.0.1');
    try {
      const base = await app.getUrl();
      for (const [path, data] of [
        ['/health', { status: 'ok' }],
        ['/health/ready', { status: 'ready', features: { torrent: { status: 'disabled' } } }],
        ['/health/ready/torrent', { status: 'disabled' }],
      ] as const) {
        const response = await fetch(`${base}/api/v1${path}`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ data });
      }
      for (const path of [
        '/torrent-sessions',
        '/torrent-hls/anything',
        '/health/torrent-metrics',
      ]) {
        expect((await fetch(`${await app.getUrl()}/api/v1${path}`)).status).toBe(404);
      }
    } finally {
      await app.close();
    }
  });
});
