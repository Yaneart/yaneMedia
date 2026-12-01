import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { MediaEgress } from '../../src/media/media-egress';

it('tunnels public addresses over the configured socket and rejects private ones', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-egress-'));
  const path = join(dir, 'proxy.sock');
  const targets: string[] = [];
  const server = createServer();
  server.on('connect', (request, socket) => {
    targets.push(request.url ?? '');
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const egress = new MediaEgress({
    get: (key: string) => (key === 'MEDIA_EGRESS_SOCKET' ? path : undefined),
  } as ConfigService);
  try {
    await expect(
      egress.fetch('https://127.0.0.1/', { signal: AbortSignal.timeout(1_000) }),
    ).rejects.toMatchObject({
      cause: { message: 'Media proxy target must resolve to public IP addresses' },
    });
    expect(targets).toEqual([]);
    await expect(
      egress.fetch('https://1.1.1.1/', { signal: AbortSignal.timeout(1_000) }),
    ).rejects.toThrow();
    expect(targets).toEqual(['1.1.1.1:443']);
  } finally {
    await egress.onModuleDestroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(['missing', 'silent', 'stalled-tunnel'])(
  'uses direct egress when Happ is %s and probes Happ again after recovery',
  async (failure) => {
    const dir = await mkdtemp(join(tmpdir(), 'media-egress-'));
    const happPath = join(dir, 'happ.sock');
    const directPath = join(dir, 'direct.sock');
    let healthy = false;
    let directRequests = 0;
    const sockets = new Set<Socket>();
    const happSockets = new Set<Socket>();
    const mockProxy = (isDirect: boolean) => {
      const server = createServer();
      server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('error', () => socket.destroy());
        if (!isDirect) happSockets.add(socket);
        socket.on('close', () => {
          sockets.delete(socket);
          happSockets.delete(socket);
        });
      });
      server.on('connect', (_request, socket) => {
        if (!isDirect && !healthy && failure === 'silent') return;
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        socket.once('data', () => {
          if (!isDirect && !healthy) return;
          if (isDirect) directRequests += 1;
          socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
        });
      });
      return server;
    };
    const happ = mockProxy(false);
    const direct = mockProxy(true);
    const listen = (server: ReturnType<typeof createServer>, path: string) =>
      new Promise<void>((resolve) => server.listen(path, resolve));
    await listen(direct, directPath);
    if (failure !== 'missing') await listen(happ, happPath);
    const paths: Record<string, string> = {
      MEDIA_EGRESS_SOCKET: happPath,
      MEDIA_EGRESS_DIRECT_SOCKET: directPath,
    };
    const egress = new MediaEgress({ get: (key: string) => paths[key] } as ConfigService);
    const url = 'http://1.1.1.1/';
    try {
      await expect(egress.fetch(url).then((response) => response.text())).resolves.toBe('ok');
      expect(directRequests).toBe(1);

      if (failure === 'missing') await listen(happ, happPath);
      healthy = true;
      await expect(egress.fetch(url).then((response) => response.text())).resolves.toBe('ok');
      expect(directRequests).toBe(2);
      for (const socket of happSockets) socket.destroy();

      const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 16_000);
      try {
        await expect(egress.fetch(url).then((response) => response.text())).resolves.toBe('ok');
        expect(directRequests).toBe(2);
      } finally {
        clock.mockRestore();
      }
    } finally {
      await egress.onModuleDestroy();
      for (const socket of sockets) socket.destroy();
      await Promise.all(
        [happ, direct].map(
          (server) => new Promise<void>((resolve) => server.close(() => resolve())),
        ),
      );
      await rm(dir, { recursive: true, force: true });
    }
  },
);
