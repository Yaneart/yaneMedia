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
      secrets?: unknown[];
      ports?: unknown[];
      volumes: Array<{ type: string; source: string; read_only: boolean }>;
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
    expect(backend.secrets ?? []).toEqual([]);
    expect(Object.keys(backend.depends_on)).toEqual(['postgres']);
    expect(Object.keys(backend.networks).sort()).toEqual(['app', 'database']);
    expect(frontend.environment.VITE_SERVER_TORRENT_ENABLED).toBeUndefined();
    expect(Object.keys(backend.environment).join(' ')).not.toMatch(
      /TORRSERVER_(USERNAME|PASSWORD)|TORRENT_IDEMPOTENCY/,
    );
  });

  const launchers: [string, string[]][] = [
    ['sh', ['scripts/start.sh', '--check']],
    ...(process.platform === 'win32'
      ? [
          [
            'powershell',
            ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/start.ps1', '-Check'],
          ] as [string, string[]],
        ]
      : []),
  ];
  const laptopServices = () =>
    spawnSync(
      process.platform === 'win32' ? 'sh' : 'bash',
      ['deploy/laptop/compose.sh', 'config', '--services'],
      {
        cwd: root,
        encoding: 'utf8',
      },
    );

  it('keeps only the five Laptop services active', () => {
    const result = laptopServices();
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/).sort()).toEqual([
      'backend',
      'frontend',
      'happ',
      'media-direct',
      'postgres',
    ]);
  });

  it.each(launchers)('%s validates Compose without starting services', (command, args) => {
    const result = spawnSync(command, args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, COMPOSE_PROFILES: '' },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Compose configuration is valid. No services changed.');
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
            /\/(backend\/(src|drizzle)|frontend\/(src|public|index\.html)|scripts\/dev-catalog\.mjs)$/,
          );
        }
      }
    }
  });
});
