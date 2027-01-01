import { execFileSync, spawnSync } from 'node:child_process';
import { devNull } from 'node:os';
import { resolve } from 'node:path';

type ComposeConfig = {
  name: string;
  services: Record<
    string,
    {
      environment: Record<string, string>;
      depends_on: Record<string, { condition: string }>;
      networks: Record<string, unknown>;
      healthcheck: { test: string[] };
      build: { target?: string; dockerfile?: string };
      network_mode?: string;
      secrets?: unknown[];
      ports?: unknown[];
      volumes: Array<{ target: string; type: string; source: string; read_only: boolean }>;
    }
  >;
  volumes: Record<string, { name: string }>;
};
const root = resolve(__dirname, '../../..');
const dockerAvailable = spawnSync('docker', ['compose', 'version']).status === 0;
const describeCompose = dockerAvailable ? describe : describe.skip;

describeCompose('Deployment configuration (Docker Compose CLI required)', () => {
  it('runs only the API, Web and database, without engine credentials', () => {
    const config = JSON.parse(
      execFileSync('docker', ['compose', '-f', 'compose.yaml', 'config', '--format', 'json'], {
        cwd: root,
        encoding: 'utf8',
      }),
    ) as ComposeConfig;
    expect(Object.keys(config.services).sort()).toEqual(['backend', 'frontend', 'postgres']);
    const { backend, frontend } = config.services;
    expect(backend.depends_on.postgres.condition).toBe('service_healthy');
    expect(backend.build).toMatchObject({ dockerfile: 'server/Dockerfile', target: 'runtime' });
    expect(backend.healthcheck.test).toContain('http://127.0.0.1:3000/api/v1/health/ready');
    expect(backend.volumes.map(({ target }) => target).sort()).toEqual([
      '/app/storage/media-assets',
      '/app/storage/playback-ad-videos',
      '/app/storage/profile-assets',
    ]);
    expect(backend.secrets ?? []).toEqual([]);
    expect(Object.keys(backend.depends_on)).toEqual(['postgres']);
    expect(Object.keys(backend.networks).sort()).toEqual(['app', 'database']);
    expect(frontend.environment.VITE_SERVER_TORRENT_ENABLED).toBeUndefined();
    expect(Object.keys(backend.environment).join(' ')).not.toMatch(
      /TORRSERVER_(USERNAME|PASSWORD)|TORRENT_IDEMPOTENCY/,
    );
  });

  const laptopServices = () =>
    spawnSync(
      process.platform === 'win32' ? 'sh' : './deploy/laptop/compose.sh',
      process.platform === 'win32'
        ? ['./deploy/laptop/compose.sh', 'config', '--services']
        : ['config', '--services'],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, COMPOSE_PROFILES: '' },
      },
    );

  it('shares loopback with Laptop Caddy and exposes only its ports', () => {
    const { services } = JSON.parse(
      execFileSync(
        'docker',
        [
          'compose',
          '-f',
          'compose.yaml',
          '-f',
          'deploy/laptop/compose.yaml',
          'config',
          '--format',
          'json',
        ],
        { cwd: root, encoding: 'utf8', env: { ...process.env, AUTH_PROXY_KEY: 'a'.repeat(64) } },
      ),
    ) as ComposeConfig;
    const { backend, frontend, postgres } = services;
    expect(frontend.network_mode).toBe('service:backend');
    expect(frontend.ports).toBeUndefined();
    expect(postgres.ports).toBeUndefined();
    expect(backend.ports).toHaveLength(3);
    expect(backend.ports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: 80, published: '80' }),
        expect.objectContaining({ target: 443, published: '443' }),
        expect.objectContaining({ target: 8080, host_ip: '127.0.0.1', published: '8080' }),
      ]),
    );
    expect(backend.environment.DEV_CONTAINER).toBe('0');
    expect(backend.environment.LAPTOP_INGRESS).toBe('1');
    for (const service of [backend, frontend]) {
      expect(service.environment.AUTH_PROXY_KEY).toBe('a'.repeat(64));
    }
  });

  it('includes TURN by default on Laptop', () => {
    const result = laptopServices();
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/).sort()).toEqual([
      'backend',
      'frontend',
      'happ',
      'media-direct',
      'postgres',
      'turn',
    ]);
  });
});

describeCompose('Local development stack', () => {
  it('isolates data, secrets and ports and waits for the API before serving Web', () => {
    const dev = JSON.parse(
      execFileSync(
        'docker',
        [
          'compose',
          '--env-file',
          devNull,
          '-p',
          'yanemedia-dev',
          '-f',
          'compose.dev.yaml',
          'config',
          '--format',
          'json',
        ],
        {
          cwd: root,
          encoding: 'utf8',
          env: {
            ...process.env,
            COMPOSE_PROJECT_NAME: 'yanemedia',
            TELEGRAM_BOT_TOKEN: 'forbidden',
          },
        },
      ),
    ) as ComposeConfig;
    expect(dev.name).toBe('yanemedia-dev');
    expect(Object.keys(dev.services).sort()).toEqual(['backend', 'frontend', 'postgres']);
    const { backend, frontend, postgres } = dev.services;
    expect(backend.build.target).toBe('development');
    expect(backend.environment.DEV_CONTAINER).toBe('1');
    expect(backend.healthcheck.test).toContain('http://127.0.0.1:3000/api/v1/health/ready');
    expect(postgres.ports).toBeUndefined();
    expect(frontend.depends_on.backend.condition).toBe('service_healthy');
    expect(frontend.environment.VITE_SERVER_TORRENT_ENABLED).toBeUndefined();
    expect(backend.environment.TORRENT_STREAMING_ENABLED).toBeUndefined();
    expect(backend.environment.DATABASE_URL).toBe(
      'postgresql://dev:dev@postgres:5432/yanemedia_dev',
    );
    expect(Object.keys(backend.environment).join(' ')).not.toMatch(
      /TELEGRAM|SMTP|WEB_PUSH|TORRSERVER/,
    );
    for (const [service, port] of [
      [backend, '3000'],
      [frontend, '5173'],
    ] as const) {
      expect(service.ports).toEqual([
        expect.objectContaining({ host_ip: '127.0.0.1', published: port }),
      ]);
    }
    for (const service of [backend, frontend, postgres]) {
      for (const mount of service.volumes) {
        if (mount.type === 'volume') {
          expect(dev.volumes[mount.source].name).toBe('yanemedia-dev_' + mount.source);
        } else {
          expect(mount.read_only).toBe(true);
          expect(mount.source.replaceAll('\\', '/')).toMatch(
            /\/(frontend\/(src|public|index\.html))$/,
          );
        }
      }
    }
  });
});
