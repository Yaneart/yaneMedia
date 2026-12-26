import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { MediaEgress } from '../../src/media/media-egress';

function socketPath(dir: string, name: string) {
  return process.platform === 'win32'
    ? '\\\\.\\pipe\\' + dir.slice(-6) + '-' + name
    : join(dir, name);
}

it('tunnels public addresses over the configured socket and rejects private ones', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-egress-'));
  const path = socketPath(dir, 'proxy.sock');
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
    const happPath = socketPath(dir, 'happ.sock');
    const directPath = socketPath(dir, 'direct.sock');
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
      const streamingFetch = egress.streamingOptions().fetch!;
      await expect(streamingFetch(url).then((response) => response.text())).resolves.toBe('ok');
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

it('keeps a streaming lookup on Happ past the metadata fallback deadline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-egress-'));
  const path = socketPath(dir, 'proxy.sock');
  const server = createServer();
  server.on('connect', (_request, socket) => {
    socket.on('error', () => socket.destroy());
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', () => {
      const timer = setTimeout(() => {
        socket.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
      }, 1_150);
      socket.once('close', () => clearTimeout(timer));
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const paths: Record<string, string> = {
    MEDIA_EGRESS_SOCKET: path,
    MEDIA_EGRESS_DIRECT_SOCKET: socketPath(dir, 'missing.sock'),
  };
  const egress = new MediaEgress({ get: (key: string) => paths[key] } as ConfigService);
  try {
    await expect(
      egress.streamingOptions().fetch!('http://1.1.1.1/').then((response) => response.text()),
    ).resolves.toBe('ok');
  } finally {
    await egress.onModuleDestroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

it('preserves streaming redirect limits and strips credentials on cross-origin redirects', async () => {
  const egress = new MediaEgress({
    get: (key: string) => (key === 'MEDIA_EGRESS_SOCKET' ? '/unused.sock' : undefined),
  } as ConfigService);
  const fetch = jest.spyOn(egress, 'fetch').mockImplementation(async (url, init) => {
    expect(init?.redirect).toBe('manual');
    if (String(url) === 'https://api.example/') {
      return Response.redirect('https://cdn.example/video');
    }
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    return new Response('ok');
  });
  try {
    const init = { headers: { authorization: 'Bearer test-token' } };
    await expect(egress.streamingOptions(0).fetch!('https://api.example/', init)).rejects.toThrow(
      'Streaming provider redirect limit exceeded',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(
      egress.streamingOptions().fetch!('https://api.example/', init),
    ).resolves.toBeInstanceOf(Response);
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    await egress.onModuleDestroy();
  }
});

it.each([
  ['https://shikimori.io/uploads/poster/animes/1/a.jpg', undefined],
  [
    'https://shikimori.one/api/graphql',
    { method: 'POST', body: JSON.stringify({ query: '{ animes { id } }' }) },
  ],
] as const)(
  'retries a stalled Shikimori request through Happ before direct fallback: %s',
  async (url, init) => {
    const egress = new MediaEgress({ get: (key: string) => '/' + key } as ConfigService);
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(new Response('ok'));
    try {
      expect(await (await egress.fetch(url, init)).text()).toBe('ok');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(Reflect.get(fetchMock.mock.calls[1][1]!, 'dispatcher')).toBe(
        Reflect.get(fetchMock.mock.calls[0][1]!, 'dispatcher'),
      );
    } finally {
      fetchMock.mockRestore();
      await egress.onModuleDestroy();
    }
  },
);

it('bounds Shikimori retries and returns rate limits without replaying them', async () => {
  const egress = new MediaEgress({ get: (key: string) => '/' + key } as ConfigService);
  const request = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockRejectedValue(new TypeError('network'));
  try {
    const url = 'https://shikimori.io/api/animes';
    expect((await egress.fetch(url)).status).toBe(429);
    expect(request).toHaveBeenCalledTimes(1);
    request.mockClear();
    await expect(egress.fetch(url)).rejects.toThrow('network');
    expect(request).toHaveBeenCalledTimes(4);
    const routes = request.mock.calls.map(([, init]) => Reflect.get(init!, 'dispatcher'));
    expect(routes[2]).toBe(routes[0]);
    expect(routes[3]).not.toBe(routes[0]);
  } finally {
    request.mockRestore();
    await egress.onModuleDestroy();
  }
});

it('allows a full Shikimori search page to take one second without restarting it', async () => {
  const egress = new MediaEgress({ get: (key: string) => '/' + key } as ConfigService);
  jest.useFakeTimers();
  const request = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    init?.signal?.throwIfAborted();
    return new Response('ok');
  });
  try {
    const response = egress.fetch('https://shikimori.io/api/graphql', {
      method: 'POST',
      body: JSON.stringify({ query: 'query { animes(limit: 49) { id } }' }),
    });
    await jest.advanceTimersByTimeAsync(1000);
    expect(request).toHaveBeenCalledTimes(1);
    expect((await response).status).toBe(200);
  } finally {
    request.mockRestore();
    jest.useRealTimers();
    await egress.onModuleDestroy();
  }
});
