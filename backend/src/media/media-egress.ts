import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Client, ProxyAgent, type Dispatcher } from 'undici';
import { isPublicIpAddress } from './assets/network-address';

type ConnectOptions = Omit<Dispatcher.ConnectOptions, 'origin'>;
type ConnectCallback = (error: Error | null, data: Dispatcher.ConnectData) => void;
type ResolveAddresses = (hostname: string) => Promise<LookupAddress[]>;

const HAPP_RESPONSE_TIMEOUT_MS = 900;
// A 49-result Shikimori GraphQL page regularly takes over 900 ms just for headers.
const SHIKIMORI_RESPONSE_TIMEOUT_MS = 1_500;
const HAPP_STREAMING_RESPONSE_TIMEOUT_MS = 1_900;
const HAPP_RETRY_INTERVAL_MS = 15_000;
const MAX_TRACKED_ORIGINS = 64;

class PublicProxyClient extends Client {
  constructor(
    origin: URL,
    socketPath: string,
    private readonly resolve: ResolveAddresses,
  ) {
    super(origin, { socketPath, connectTimeout: 2_000, headersTimeout: 2_000 });
  }

  override connect(options: ConnectOptions): Promise<Dispatcher.ConnectData>;
  override connect(options: ConnectOptions, callback: ConnectCallback): void;
  override connect(
    options: ConnectOptions,
    callback?: (error: Error | null, data?: Dispatcher.ConnectData) => void,
  ) {
    const connection = this.connectPublicAddress(options);
    if (!callback) return connection;
    void connection.then(
      (data) => callback(null, data),
      (error) => callback(error),
    );
  }

  private async connectPublicAddress(options: ConnectOptions): Promise<Dispatcher.ConnectData> {
    const target = new URL(`http://${options.path}`);
    const hostname = target.hostname.replace(/^\[|\]$/g, '');
    const literalFamily = isIP(hostname);
    const addresses = literalFamily
      ? [{ address: hostname, family: literalFamily }]
      : await this.resolve(hostname);
    if (
      addresses.length === 0 ||
      addresses.some(
        ({ address, family }) =>
          !isPublicIpAddress(address) || (family === 6 && !/^[23][0-9a-f]{3}:/i.test(address)),
      )
    ) {
      throw new Error('Media proxy target must resolve to public IP addresses');
    }

    // The proxy connects to the validated IP. Undici still checks TLS against the original host.
    const { address, family } = addresses[0];
    const authority = `${family === 6 ? `[${address}]` : address}:${target.port || 80}`;
    return super.connect({
      ...options,
      path: authority,
      headers: { ...options.headers, host: authority },
    });
  }
}

function proxyAgent(socketPath: string, resolve: ResolveAddresses) {
  return new ProxyAgent({
    uri: 'http://localhost',
    proxyTunnel: true,
    connectTimeout: 5_000,
    requestTls: { timeout: 2_000 },
    connections: 8,
    clientFactory: (origin) => new PublicProxyClient(origin, socketPath, resolve),
  });
}

function fetchThrough(dispatcher: ProxyAgent, input: string | URL, init?: RequestInit) {
  const options = { ...init, dispatcher };
  return fetch(input, options);
}

@Injectable()
export class MediaEgress implements OnModuleDestroy {
  private readonly proxy: ProxyAgent | undefined;
  private readonly direct: ProxyAgent | undefined;
  private readonly retryProxyAt = new Map<string, number>();

  constructor(config: ConfigService) {
    const socketPath = config.get<string>('MEDIA_EGRESS_SOCKET');
    if (!socketPath) return;
    this.proxy = proxyAgent(socketPath, (hostname) =>
      lookup(hostname, { all: true, order: 'ipv4first' }),
    );
    const directPath = config.get<string>('MEDIA_EGRESS_DIRECT_SOCKET');
    if (!directPath || directPath === socketPath) return;
    const direct = proxyAgent(directPath, async (hostname): Promise<LookupAddress[]> => {
      // Resolve over the same physical network, even when the system resolver is stuck in the VPN.
      const url = new URL('https://1.1.1.1/dns-query');
      url.search = new URLSearchParams({ name: hostname, type: 'A' }).toString();
      const response = await fetchThrough(direct, url, {
        headers: { accept: 'application/dns-json' },
        redirect: 'error',
        signal: AbortSignal.timeout(1_500),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return [];
      }
      const result = (await response.json()) as {
        Status: number;
        Answer?: { type: number; data: string }[];
      };
      return result.Status === 0
        ? (result.Answer ?? [])
            .filter(({ type }) => type === 1)
            .map(({ data }) => ({ address: data, family: 4 }))
        : [];
    });
    this.direct = direct;
  }

  get enabled(): boolean {
    return this.proxy !== undefined;
  }

  async fetch(
    input: string | URL,
    init?: RequestInit,
    happResponseTimeoutMs?: number,
  ): Promise<Response> {
    if (!this.proxy) return fetch(input, init);
    const method = init?.method?.toUpperCase() ?? 'GET';
    const replayable = method === 'GET' || method === 'HEAD' || isGraphqlQuery(method, init?.body);
    if (!this.direct || !replayable) {
      return fetchThrough(this.proxy, input, init);
    }

    const { origin, hostname } = new URL(input);
    // Direct connections to Shikimori often reset. Bound each attempt so stalled requests release download slots.
    const shikimori = hostname === 'shikimori.io' || hostname === 'shikimori.one';
    const attempts = shikimori ? 3 : 1;
    const timeout = shikimori
      ? Math.min(happResponseTimeoutMs ?? Infinity, SHIKIMORI_RESPONSE_TIMEOUT_MS)
      : (happResponseTimeoutMs ?? HAPP_RESPONSE_TIMEOUT_MS);
    for (let i = 0; i < attempts; i++) {
      if ((this.retryProxyAt.get(origin) ?? 0) > Date.now()) break;
      init?.signal?.throwIfAborted();
      const budget = new AbortController();
      const timer = setTimeout(() => budget.abort(), timeout);
      const signal = init?.signal ? AbortSignal.any([init.signal, budget.signal]) : budget.signal;
      try {
        const response = await fetchThrough(this.proxy, input, { ...init, signal });
        this.retryProxyAt.delete(origin);
        return response;
      } catch (error) {
        if (init?.signal?.aborted) throw error;
      } finally {
        clearTimeout(timer);
      }
    }

    const response = await fetchThrough(this.direct, input, init);
    if (response.ok && (this.retryProxyAt.get(origin) ?? 0) <= Date.now()) {
      const oldest = this.retryProxyAt.keys().next().value;
      if (oldest !== undefined && this.retryProxyAt.size >= MAX_TRACKED_ORIGINS) {
        this.retryProxyAt.delete(oldest);
      }
      this.retryProxyAt.set(origin, Date.now() + HAPP_RETRY_INTERVAL_MS);
    }
    return response;
  }

  providerOptions() {
    return this.enabled ? { fetch: this.fetch.bind(this) } : {};
  }

  streamingOptions(maxRedirects = 2) {
    if (!this.enabled) return {};

    return {
      fetch: async (input: string | URL, init?: RequestInit) => {
        const method = init?.method?.toUpperCase() ?? 'GET';
        if ((method !== 'GET' && method !== 'HEAD') || init?.body != null) {
          throw new TypeError('Streaming provider requests must use GET or HEAD without a body');
        }

        let url = new URL(input);
        const headers = new Headers(init?.headers);
        const visited = new Set<string>();
        for (let redirects = 0; ; redirects += 1) {
          if (
            (url.protocol !== 'https:' && url.protocol !== 'http:') ||
            url.username ||
            url.password ||
            visited.has(url.href)
          ) {
            throw new TypeError('Invalid streaming provider URL');
          }
          visited.add(url.href);

          const response = await this.fetch(
            url,
            { ...init, headers, redirect: 'manual' },
            HAPP_STREAMING_RESPONSE_TIMEOUT_MS,
          );
          const location = redirectLocation(response);
          if (!location) return response;

          await response.body?.cancel();
          if (redirects >= maxRedirects) {
            throw new TypeError('Streaming provider redirect limit exceeded');
          }
          const next = new URL(location, url);
          if (next.origin !== url.origin) {
            headers.delete('authorization');
            headers.delete('cookie');
            headers.delete('proxy-authorization');
          }
          url = next;
        }
      },
    };
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.proxy?.destroy(), this.direct?.destroy()]);
  }
}

function isGraphqlQuery(method: string, body: RequestInit['body']): boolean {
  if (method !== 'POST' || typeof body !== 'string') return false;
  try {
    const { query, operationName } = JSON.parse(body) as {
      query?: unknown;
      operationName?: string;
    };
    return operationName == null && typeof query === 'string' && /^\s*(?:query\b|\{)/.test(query);
  } catch {
    return false;
  }
}

export function redirectLocation(response: Response): string | null {
  return [301, 302, 303, 307, 308].includes(response.status)
    ? response.headers.get('location')
    : null;
}
