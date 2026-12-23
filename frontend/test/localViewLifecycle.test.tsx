import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register({ url: 'http://localhost:5174' });
Object.defineProperty(globalThis, 'MediaSource', {
  configurable: true,
  value: { isTypeSupported: () => true },
});
const { act, StrictMode, useLayoutEffect } = await import('react');
const { render, fireEvent, screen, waitFor, cleanup } = await import('@testing-library/react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { MemoryRouter } = await import('react-router');
const { AuthContext } = await import('../src/entities/auth/model/authContext');
const { pairingStorage } = await import('../src/features/companion/model/pairingStorage');
const { useLocalTorrent } = await import('../src/features/torrent-launch/model/useLocalTorrent');
const episodeModel = await import('../src/features/torrent-launch/model/torrentEpisodes');
const { TorrentFilePicker } = await import('../src/features/torrent-launch/ui/TorrentFilePicker');
const { TorrentResumePrompt } =
  await import('../src/features/torrent-launch/ui/TorrentResumePrompt');
const noop = () => {};
let launch: any;
let filePickerMounts = 0;
mock.module('@/shared/config/serverTorrent', () => ({ SERVER_TORRENT_ENABLED: false }));
mock.module('@/features/torrent-launch', () => ({
  ...episodeModel,
  useLocalTorrent,
  TorrentFilePicker: (props: Parameters<typeof TorrentFilePicker>[0]) => {
    useLayoutEffect(() => {
      filePickerMounts++;
    }, []);
    return <TorrentFilePicker {...props} />;
  },
  TorrentPreparation: () => null,
  TorrentResumePrompt,
  TorrentLaunch: () => {
    throw new Error('Public mounted server launch');
  },
  LocalTorrentLaunch: (props: any) => {
    launch = props;
    return null;
  },
}));
mock.module('@/features/favorite', () => ({
  FavoriteButton: () => null,
  useFavorites: () => ({
    isFavorite: () => false,
    isFavoriteUpdating: () => false,
    addFavorite: noop,
    removeFavorite: noop,
    canUpdateFavorites: false,
  }),
}));
mock.module('@/pages/media/ui/MediaCommunity', () => ({ MediaCommunity: () => null }));
mock.module('@/features/user-rating', () => ({ UserRating: () => null }));
mock.module('@/widgets/media-info', () => ({
  MediaInfo: () => null,
  MediaDescriptionPanel: () => null,
}));
const { PlaybackSessionProvider, usePlaybackSession } =
  await import('../src/features/playback-session');
import type { PlaybackSessionContextValue } from '../src/features/playback-session/model/playbackSessionContext';
import type { AuthState } from '../src/entities/auth/model/authContext';
let history: PlaybackSessionContextValue;
function Probe() {
  history = usePlaybackSession();
  return null;
}
const players: FakePlayer[] = [];
class FakePlayer extends HTMLElement {
  host: any;
  navigation: any;
  descriptor: any;
  options: any;
  timeoutWrites = 0;
  timeout = 15000;
  selection = { audioId: null, textId: null, qualityId: null };
  position = 0;
  intent = 'playing';
  get commandTimeoutMs() {
    return this.timeout;
  }
  set commandTimeoutMs(value: number) {
    this.timeoutWrites++;
    this.timeout = value;
  }
  runtime = {
    getSnapshot: () => ({
      source: this.descriptor && { id: this.descriptor.id, revision: this.descriptor.revision },
      playback: this.intent,
      intent: this.intent,
      playbackRate: 1,
      pending: null,
      positionSeconds: this.position,
      durationSeconds: 100,
      selection: this.selection,
      textTracks: [],
      seekable: [],
    }),
  };
  setSource = mock(async (source: any, options: any) => {
    this.descriptor = source;
    this.options = options;
    this.position = options.positionSeconds;
    this.intent = options.intent;
    if (options.adBreak) await holdPreroll?.();
  });
  selectAudio = mock(async () => {});
  selectQuality = mock(async () => {});
  pause = mock(async () => {});
  playAdBreak = mock(async (_adBreak: unknown) => true);
  navigate = mock(async (direction: 'previous' | 'next') => {
    await this.navigation[direction]({ signal: AbortSignal.timeout(2000) });
  });
  connectedCallback() {
    players.push(this);
  }
  emit(position: number, pending: any = null, intent = this.intent) {
    this.position = position;
    this.intent = intent;
    const snapshot = { ...this.runtime.getSnapshot(), pending };
    this.dispatchEvent(
      new CustomEvent('yp-positionchange', { detail: { source: snapshot.source, snapshot } }),
    );
    this.dispatchEvent(
      new CustomEvent('yp-statechange', { detail: { source: snapshot.source, snapshot } }),
    );
  }
}
customElements.define('yane-player', FakePlayer);
mock.module('@yaneart/yaneplayer', () => ({}));
const { MediaView } = await import('../src/pages/media/ui/MediaView');
const originalFetch = globalThis.fetch;
let client: InstanceType<typeof QueryClient>;
let holdPreroll: (() => Promise<void>) | undefined;
afterEach(async () => {
  holdPreroll = undefined;
  await act(async () => {
    cleanup();
    client?.clear();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  localStorage.clear();
  sessionStorage.clear();
  players.length = 0;
  filePickerMounts = 0;
  mock.restore();
  globalThis.fetch = originalFetch;
});
afterAll(() => GlobalRegistrator.unregister());

const mediaRef = 'work_0b02a880-8fdd-43b6-92f2-7a093d9eab60';
const guest: AuthState = { status: 'guest', user: null };
const alice: AuthState = {
  status: 'authenticated',
  user: { email: 'alice@example.test', displayName: 'Alice', createdAt: new Date().toISOString() },
};
function fixture(
  options: {
    auth?: AuthState;
    historyGate?: Promise<any>;
    writeGate?: Promise<void>;
    sourcesPending?: boolean;
    accountEntries?: any[];
    thirdEpisode?: boolean;
    nextProbeGate?: Promise<void>;
    movie?: boolean;
    animeMovie?: boolean;
    loadAds?: () => Promise<Response>;
  } = {},
) {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const session = 'a'.repeat(32),
    first = 'b'.repeat(32),
    second = 'c'.repeat(32),
    third = '9'.repeat(32),
    audio = 'd'.repeat(64);
  const requests: string[] = [],
    posts: any[] = [],
    accountWrites: any[] = [];
  let helperRunning = true;
  const state: any = {
    sessionId: session,
    revision: 1,
    state: 'awaiting_file',
    files: [
      {
        fileRef: first,
        name:
          options.movie || options.animeMovie
            ? 'Dune.Part.Two.2024.BDRip.1080p.long-release-name.mkv'
            : 'S01E01.mkv',
        size: 1000,
      },
      ...(!options.movie && !options.animeMovie
        ? [{ fileRef: second, name: 'S01E02.mkv', size: 1000 }]
        : []),
      ...(options.thirdEpisode ? [{ fileRef: third, name: 'S01E03.mkv', size: 1000 }] : []),
    ],
    downloadedBytes: 0,
  };
  let sourceRevision = 0;
  const operations = new Map();
  spyOn(pairingStorage, 'read').mockResolvedValue('e'.repeat(64));
  globalThis.fetch = mock(async (input, init) => {
    if (!String(input).startsWith('http://127.0.0.1:45723')) {
      const url = String(input);
      expect(url).not.toContain('torrent-sessions');
      if (url.endsWith('/playback/ads'))
        return options.loadAds?.() ?? Response.json({ data: null });
      if (url.includes('/continue-watching')) {
        if (init?.method === 'PUT') {
          const body = JSON.parse(init.body as string);
          accountWrites.push(body);
          if (options.writeGate) await options.writeGate;
          return Response.json({
            data: { entries: [{ ...body, mediaRef, updatedAt: new Date().toISOString() }] },
          });
        }
        return Response.json({
          data: options.historyGate
            ? await options.historyGate
            : { entries: options.accountEntries ?? [] },
        });
      }
      return new Promise<Response>(() => {});
    }
    const path = new URL(String(input)).pathname;
    requests.push(path);
    if (!helperRunning) throw new TypeError('helper stopped');
    expect(path).not.toContain('torrent-sessions');
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    if (path === '/hello')
      return Response.json({
        product: 'yaneCompanion',
        helperVersion: '0.3.0-dev',
        api: { major: 1, minor: 0 },
        capabilities: [
          'pairing.v1',
          'torrent-admission.v1',
          'torrent-files.v1',
          'sessions.v1',
          'hls.mse',
          'timeline.windowed-vod',
          'video.original',
          'audio.aac',
          'audio.select',
          'text.prepared',
        ],
      });
    if (path === '/v1/controllers')
      return Response.json({ controllerId: 'f'.repeat(32), controllerToken: 'e'.repeat(64) });
    if (path === '/v1/sessions')
      return Response.json({
        sessionId: session,
        operationId: (init!.headers as any)['Idempotency-Key'],
        revision: 1,
        state: 'metadata',
      });
    if (path.endsWith('/commands')) {
      const body = JSON.parse(init!.body as string);
      posts.push(body);
      if (body.action === 'probe' && body.fileRef === second) await options.nextProbeGate;
      expect(body.expectedRevision).toBe(state.revision++);
      const key = (init!.headers as any)['Idempotency-Key'];
      operations.set(key, {
        sessionId: session,
        operationId: key,
        revision: state.revision,
        state: 'ready',
      });
      if (body.action === 'probe') {
        if (state.selectedFileRef !== body.fileRef) sourceRevision = 0;
        state.selectedFileRef = body.fileRef;
        state.probe = {
          durationSeconds: 100,
          video: { contentType: 'video/mp4; codecs="avc1.640028"' },
          audioTracks: [
            { audioRef: audio, label: 'Original', codec: 'aac', channels: 2, default: true },
          ],
          outputs: ['original'],
        };
        state.state = 'awaiting_target';
      } else {
        state.target = body.target;
        state.state = 'ready';
        state.source = {
          id: (state.selectedFileRef === first
            ? '1'
            : state.selectedFileRef === second
              ? '2'
              : '3'
          ).repeat(32),
          revision: ++sourceRevision,
          type: 'hls',
          url: `http://127.0.0.1:45723/v1/media/${'f'.repeat(64)}/master.m3u8`,
          audioTracks: state.probe.audioTracks,
          textTracks: [],
          timeline: {
            mode: 'windowed-vod',
            continuous: true,
            absoluteAnchorSeconds: body.target.positionSeconds,
            mediaAnchorSeconds: 0,
            durationSeconds: 100,
          },
        };
      }
      return Response.json({ sessionId: session, operationId: key, revision: state.revision });
    }
    if (path.startsWith('/v1/operations/'))
      return Response.json(operations.get(path.split('/').at(-1)));
    if (path === `/v1/sessions/${session}`) return Response.json(state);
    if (path.endsWith('/progress')) return new Response(null, { status: 204 });
    throw new Error('Unexpected request: ' + path);
  }) as typeof fetch;
  let auth = options.auth ?? guest,
    visible = true;
  const tree = () => (
    <StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AuthContext
            value={{
              state: auth,
              setAuthenticated: noop,
              setGuest: noop,
              refresh: async () => {},
            }}
          >
            <PlaybackSessionProvider>
              <Probe />
              {visible ? (
                <MediaView
                  media={
                    {
                      mediaRef: mediaRef as any,
                      type: options.animeMovie ? 'anime' : options.movie ? 'movie' : 'series',
                      ...(options.animeMovie ? { animeKind: 'movie', episodes: [] } : {}),
                      title: 'Fixture',
                      backdrop: { url: '/fixture-backdrop.jpg' },
                      slug: 'fixture',
                      genres: [],
                      countries: [],
                      languages: [],
                      persons: [],
                      seasons: [
                        { number: 1, episodes: [{ episodeNumber: 1 }, { episodeNumber: 2 }] },
                      ],
                    } as any
                  }
                  animeSeasonChain={[]}
                  onAnimeSeasonChange={noop}
                  availability={
                    options.sourcesPending
                      ? null
                      : {
                          sources: [
                            {
                              sourceRef: 'direct',
                              provider: 'fixture',
                              kind: 'mp4',
                              label: 'Direct',
                              url: '/fixture.mp4',
                              availability: 'available',
                              browserSupported: true,
                            },
                          ],
                          episodes: [1, 2].map((episodeNumber) => ({
                            seasonNumber: 1,
                            episodeNumber,
                            sources: [
                              {
                                sourceRef: `direct:${episodeNumber}`,
                                provider: 'fixture',
                                kind: 'mp4' as const,
                                label: 'Direct',
                                url: '/fixture.mp4',
                                availability: 'available' as const,
                                browserSupported: true,
                                episode: { seasonNumber: 1, episodeNumber },
                              },
                            ],
                          })),
                          checkedAt: '',
                          degraded: false,
                          hasExpiredSources: false,
                        }
                  }
                  availabilityPending={options.sourcesPending ?? false}
                  availabilityStatus={options.sourcesPending ? 'loading' : 'ready'}
                />
              ) : null}
            </PlaybackSessionProvider>
          </AuthContext>
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>
  );
  const view = render(tree());
  return {
    view,
    requests,
    posts,
    accountWrites,
    first,
    second,
    third,
    changeAuth(next: AuthState) {
      auth = next;
      view.rerender(tree());
    },
    navigate(show: boolean) {
      visible = show;
      view.rerender(tree());
    },
    restartHelper() {
      helperRunning = false;
    },
  };
}
async function startLocal() {
  if (!screen.queryByRole('tab', { name: 'Торренты' }))
    fireEvent.click(
      screen.getByRole('button', { name: /^(Выбрать источник|Direct|Торрент · на устройстве)$/ }),
    );
  fireEvent.click(screen.getByRole('tab', { name: 'Торренты' }));
  act(() => {
    launch.onStart();
    void launch.local.start(async () => ({
      kind: 'magnet',
      value: `magnet:?xt=urn:btih:${'a'.repeat(40)}`,
    }));
  });
  expect(screen.queryByRole('tab', { name: 'Торренты' }) === null).toBe(true);
  await waitFor(() => expect(players.find((p) => p.isConnected)?.descriptor).toBeDefined(), {
    timeout: 4000,
  });
  // Descriptor publication precedes the player's async initialization and
  // StrictMode's effect replay. Navigate only after the page reports ready.
  await act(async () => {});
  await waitFor(() =>
    expect(screen.queryByText('Загрузка плеера Торрент · на устройстве')).toBeNull(),
  );
  return players.find((p) => p.isConnected)!;
}

test.each([false, true])(
  'a single torrent movie has no episode menu (anime=%s)',
  async (animeMovie) => {
    fixture(animeMovie ? { animeMovie: true } : { movie: true });
    const player = await startLocal();
    await waitFor(() =>
      expect(
        client.getQueriesData({ queryKey: ['playback-ads', 'guest'] }).map(([, data]) => data),
      ).toContain(null),
    );
    expect(player.navigation.select).toBeUndefined();
    expect(player.navigation.episodes).toBeUndefined();
    expect(player.navigation.seasons).toBeUndefined();
  },
);

test('automatic file selection never flashes the file picker during startup', async () => {
  fixture();
  await startLocal();
  expect(filePickerMounts).toBe(0);
});

test('a missing saved episode still offers manual file selection', async () => {
  const app = fixture({
    auth: alice,
    accountEntries: [
      {
        mediaRef,
        mediaSnapshot: { title: 'Fixture' },
        sourceRef: 'local-torrent',
        episode: { seasonNumber: 1, episodeNumber: 9 },
        positionSeconds: 47,
        durationSeconds: 100,
        updatedAt: new Date().toISOString(),
      },
    ],
  });
  await waitFor(() => expect(history.status).toBe('ready'));
  fireEvent.click(
    screen.getByRole('button', { name: /^(Выбрать источник|Direct|Торрент · на устройстве)$/ }),
  );
  fireEvent.click(screen.getByRole('tab', { name: 'Торренты' }));
  act(() => {
    launch.onStart();
    void launch.local.start(async () => ({
      kind: 'magnet',
      value: `magnet:?xt=urn:btih:${'a'.repeat(40)}`,
    }));
  });
  await waitFor(() => expect(screen.getByLabelText('Выбор файла торрента')).toBeDefined());
  expect(app.posts).toHaveLength(0);
  expect(screen.queryByRole('tab', { name: 'Торренты' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /1 сезон · 1 серия/ }));
  await waitFor(() => expect(players.find((p) => p.isConnected)?.descriptor).toBeDefined());
  expect(app.posts[0]).toMatchObject({ action: 'probe', fileRef: app.first });
  expect(app.posts[1].target.positionSeconds).toBe(0);
});

test('Public records only confirmed local episode progress, retains pause and rejects late results after switching to direct', async () => {
  const { requests, posts, second } = fixture();
  expect(requests).toHaveLength(0);
  const player = await startLocal();
  expect(posts.map((p) => p.action)).toEqual(['probe', 'configure']);
  expect(player.descriptor.request.credentials).toBe('omit');
  expect(player.navigation.next).toBeDefined();
  act(() => {
    player.emit(30, null, 'paused');
  });
  expect(history.session).toMatchObject({
    sourceRef: 'local-torrent',
    positionSeconds: 30,
    state: 'paused',
    episode: { episodeNumber: 1 },
  });
  act(() => player.emit(90, { type: 'seek' }));
  expect(history.session?.positionSeconds).toBe(30);
  await act(async () => {
    await player.navigation.next({ signal: AbortSignal.timeout(2000) });
  });
  expect(document.querySelector('yane-player')).toBe(player);
  expect(player.options.intent).toBe('paused');
  expect(player.navigation.current.episodeId).toBe(second);
  expect(player.descriptor.revision).toBe('1'); // A different helper source restarts its revision.
  expect(player.timeoutWrites).toBe(1);
  expect(history.session).toMatchObject({
    sourceRef: 'local-torrent',
    episode: { episodeNumber: 2 },
    positionSeconds: 0,
    state: 'paused',
  });
  const saved = JSON.stringify({
    session: JSON.parse(localStorage.getItem('yanemedia-playback-session')!),
    entries: JSON.parse(localStorage.getItem('yanemedia-continue-watching')!),
  });
  expect(saved).not.toMatch(/127\.0\.0\.1|45723|fileRef|audioRef|token|master\.m3u8/);
  expect(saved).not.toContain(second);
  const oldBinding = launch.local.playback;
  fireEvent.click(screen.getByRole('button', { name: 'Торрент · на устройстве', exact: true }));
  fireEvent.click(screen.getByRole('tab', { name: 'Прямое видео' }));
  fireEvent.click(screen.getByRole('button', { name: 'Direct', exact: true }));
  await waitFor(() => expect(launch.local.snapshot).toBeNull());
  await expect(
    oldBinding.execute(
      { type: 'seek', target: { positionSeconds: 50 } },
      { signal: AbortSignal.timeout(2000), positionSeconds: 30 },
    ),
  ).rejects.toThrow();
  expect(requests).toContain('/v1/controllers/current');
});

test('a new file preparation resets the completed loading stage before awaiting and keeps one attempt id', async () => {
  let release!: () => void;
  const nextProbeGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const app = fixture({ nextProbeGate });
  await startLocal();
  expect(launch.local.preparationState).toBe('ready');
  const previousAttempt = launch.local.preparationId;
  let preparation!: Promise<unknown>;
  act(() => {
    preparation = launch.local.prepare(app.second);
  });
  try {
    expect(launch.local.pending).toBe(true);
    expect(launch.local.preparationState).toBe('probing');
    expect(launch.local.preparationId).toBe(previousAttempt + 1);
    await waitFor(() =>
      expect(app.posts.at(-1)).toMatchObject({ action: 'probe', fileRef: app.second }),
    );
    expect(launch.local.preparationState).toBe('probing');
    expect(launch.local.preparationId).toBe(previousAttempt + 1);
  } finally {
    await act(async () => {
      release();
      await preparation;
    });
  }
  expect(launch.local.pending).toBe(false);
  expect(launch.local.preparationState).toBe('ready');
  expect(launch.local.preparationId).toBe(previousAttempt + 1);
});

test.each(['paused', 'playing'] as const)(
  'an explicit %s intent during next episode preparation survives loading the new source',
  async (intent) => {
    let release!: () => void;
    const nextProbeGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = fixture({ nextProbeGate });
    const player = await startLocal();
    act(() => player.emit(30, null, intent === 'paused' ? 'playing' : 'paused'));
    let navigation!: Promise<unknown>;
    act(() => {
      navigation = player.navigation.next({ signal: AbortSignal.timeout(2000) });
    });
    try {
      await waitFor(() =>
        expect(app.posts.at(-1)).toMatchObject({ action: 'probe', fileRef: app.second }),
      );
      act(() => player.emit(30, null, intent));
      expect(player.runtime.getSnapshot().intent).toBe(intent);
    } finally {
      await act(async () => {
        release();
        await navigation;
      });
    }
    expect(player.options.intent).toBe(intent);
    expect(history.session).toMatchObject({ episode: { episodeNumber: 2 }, state: intent });
  },
);

test('episode navigation resolves only after replacing the imperative player source', async () => {
  fixture();
  const player = await startLocal();
  const previousSource = player.descriptor.id;
  await act(async () => {
    await player.navigation.next({ signal: AbortSignal.timeout(2000) });
    // The runtime releases its old transport as soon as this callback resolves.
    // A React commit after act completes would revoke that transport too late.
    expect(player.descriptor.id).not.toBe(previousSource);
  });
});

test('Public gates episode attachment on its preroll and records only content progress', async () => {
  const ads = {
    videoUrls: ['https://fixture.test/ad.mp4', 'https://fixture.test/second.mp4'],
    skipAfterSeconds: 8,
    prerollEnabled: true,
  };
  let releaseSettings!: (response: Response) => void;
  const loadAds = mock(async () =>
    loadAds.mock.calls.length === 1
      ? Response.json({ data: null })
      : new Promise<Response>((resolve) => (releaseSettings = resolve)),
  );
  const app = fixture({ loadAds });
  const player = await startLocal();
  const previousSource = player.descriptor.id;
  act(() => player.emit(30));
  let finishAd!: () => void;
  holdPreroll = () => new Promise<void>((resolve) => (finishAd = resolve));
  let navigation!: Promise<void>;
  act(() => {
    navigation = player.navigation.next({ signal: AbortSignal.timeout(3000) });
  });
  await waitFor(() => expect(loadAds).toHaveBeenCalledTimes(2));
  expect(player.descriptor.id).toBe(previousSource);
  expect(app.posts).toHaveLength(2);
  await act(async () => {
    releaseSettings(Response.json({ data: ads }));
    await navigation;
    expect(player.descriptor.id).not.toBe(previousSource);
  });
  expect(player.options.adBreak).toEqual({ videoUrls: ads.videoUrls, skipAfterSeconds: 8 });
  act(() => {
    player.dispatchEvent(new CustomEvent('yp-adstart'));
    player.emit(8);
  });
  expect(history.session).toMatchObject({ episode: { episodeNumber: 1 }, positionSeconds: 30 });
  await act(async () => {
    player.position = 0;
    finishAd();
  });
  act(() => player.emit(4));
  expect(history.session).toMatchObject({ episode: { episodeNumber: 2 }, positionSeconds: 4 });
});

test('Public keeps the same Companion session during midroll and closes it on exit', async () => {
  const adBreak = { videoUrls: ['https://fixture.test/ad.mp4'], skipAfterSeconds: 8 };
  const app = fixture({
    loadAds: async () =>
      Response.json({
        data: {
          ...adBreak,
          prerollEnabled: false,
          midrollEnabled: true,
          midrollIntervalMinutes: 1,
        },
      }),
  });
  const player = await startLocal();
  let finish!: (played: boolean) => void;
  player.playAdBreak.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  let now = performance.now();
  const time = spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const start = player.position;
    act(() => player.emit(start, null, 'playing'));
    now += 60_000;
    await act(async () => player.emit(start + 60));
    expect(player.playAdBreak).toHaveBeenCalledWith(adBreak);
    expect(player.setSource).toHaveBeenCalledTimes(1);
    expect(app.posts).toHaveLength(2);
    expect(app.requests).not.toContain('/v1/controllers/current');
    await act(async () => player.emit(85));
    expect(history.session?.positionSeconds).toBe(start + 60);
    app.navigate(false);
    await waitFor(() => expect(app.requests).toContain('/v1/controllers/current'));
    await act(async () => finish(false));
    expect(players.some((candidate) => candidate.isConnected)).toBe(false);
  } finally {
    time.mockRestore();
  }
});

test('a paused next episode confirms its own history when a different source restarts at revision one', async () => {
  const app = fixture();
  const player = await startLocal();
  act(() => player.emit(30, null, 'paused'));
  expect(history.session).toMatchObject({
    episode: { episodeNumber: 1 },
    positionSeconds: 30,
    state: 'paused',
  });
  const previousSource = { ...player.descriptor };
  await act(async () => player.navigation.next({ signal: AbortSignal.timeout(2000) }));
  expect(document.querySelector('yane-player')).toBe(player);
  expect(player.descriptor.id).not.toBe(previousSource.id);
  expect(player.descriptor.revision).toBe(previousSource.revision);
  expect(player.navigation.current.episodeId).toBe(app.second);
  expect(player.options).toMatchObject({ positionSeconds: 0, intent: 'paused' });
  expect(history.session).toMatchObject({
    episode: { episodeNumber: 2 },
    positionSeconds: 0,
    state: 'paused',
  });
});

test('confirmed endings advance consecutive episodes whose sources share revision one', async () => {
  const app = fixture({ thirdEpisode: true });
  const player = await startLocal();
  const endEpisode = () => {
    player.emit(100, null, 'playing');
    const snapshot = { ...player.runtime.getSnapshot(), playback: 'ended' };
    player.dispatchEvent(
      new CustomEvent('yp-ended', { detail: { source: snapshot.source, snapshot } }),
    );
  };
  act(endEpisode);
  await waitFor(() => expect(player.navigation.current.episodeId).toBe(app.second));
  await act(async () => {});
  act(endEpisode);
  await waitFor(() => expect(player.navigation.current.episodeId).toBe(app.third));
  expect(player.navigate).toHaveBeenCalledTimes(2);
});

test('navigation pauses playback; refresh and a fresh helper admission resume the saved episode and position', async () => {
  const first = fixture();
  let player = await startLocal();
  await act(async () => player.navigation.next({ signal: AbortSignal.timeout(2000) }));
  act(() => player.emit(42));
  act(() => first.navigate(false));
  expect(history.session).toMatchObject({
    state: 'paused',
    positionSeconds: 42,
    episode: { episodeNumber: 2 },
  });
  expect(document.querySelector('yane-player')).toBeNull();
  expect(screen.queryByRole('button', { name: /Вернуться к просмотру/ })).toBeNull();
  expect(first.requests).toContain('/v1/controllers/current');
  first.view.unmount();
  first.restartHelper();
  client.clear();
  // happy-dom has no layout. The responsive player backdrop needs a measured width.
  const fresh = fixture();
  const backdrop = document.querySelector('section[aria-label="Плеер: Fixture"] > div > div')!;
  Object.defineProperty(backdrop, 'clientWidth', { value: 600 });
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
  expect(fresh.requests).toHaveLength(0);
  expect(screen.getByText('Выберите раздачу для продолжения просмотра')).toBeDefined();
  expect(
    document.querySelector('section[aria-label="Плеер: Fixture"] img')?.getAttribute('src'),
  ).toBe('/fixture-backdrop.jpg');
  player = await startLocal();
  expect(document.querySelector('section[aria-label="Плеер: Fixture"] img')).toBeNull();
  expect(fresh.posts[0].fileRef).toBe(fresh.second);
  expect(fresh.posts[1].target.positionSeconds).toBe(42);
  expect(player.options.positionSeconds).toBe(42);
  expect(history.session?.positionSeconds).toBe(42);
});

test('local restore remains available while external source lookup is pending', async () => {
  localStorage.setItem(
    'yanemedia-continue-watching',
    JSON.stringify({
      version: 2,
      entries: [
        {
          mediaRef,
          mediaSnapshot: { title: 'Fixture' },
          sourceRef: 'local-torrent',
          episode: { seasonNumber: 1, episodeNumber: 2 },
          positionSeconds: 47,
          durationSeconds: 100,
          updatedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  const app = fixture({ sourcesPending: true });
  expect(screen.getByRole('button', { name: 'Выбрать раздачу', exact: true })).toBeDefined();
  const player = await startLocal();
  expect(app.posts[0].fileRef).toBe(app.second);
  expect(player.options.positionSeconds).toBe(47);
});

test('guest local history and playback are not inherited on login or by a different account', async () => {
  const app = fixture({
    accountEntries: [
      {
        mediaRef,
        sourceRef: 'direct',
        episode: null,
        positionSeconds: 70,
        durationSeconds: 100,
        updatedAt: new Date().toISOString(),
      },
    ],
  });
  const player = await startLocal();
  act(() => player.emit(38));
  act(() => app.changeAuth(alice));
  await waitFor(() => expect(history.status).toBe('ready'));
  expect(history.session).toBeNull();
  expect(history.continueWatchingEntries).toHaveLength(1);
  expect(history.continueWatchingEntries[0]?.positionSeconds).toBe(70);
  expect(app.accountWrites).toHaveLength(0);
  expect(app.requests).toContain('/v1/controllers/current');
  expect(document.querySelector('yane-player')).toBeNull();
  act(() => player.emit(99));
  expect(history.session).toBeNull();
  act(() => app.changeAuth(guest));
  expect(history.continueWatchingEntries[0]?.positionSeconds).toBe(38);
  expect(history.session).toBeNull();
});

test('late account history selects its saved file before preparing and account writes contain descriptive progress only', async () => {
  let resolve!: (value: any) => void;
  const historyGate = new Promise((done) => {
    resolve = done;
  });
  const app = fixture({ auth: alice, historyGate });
  fireEvent.click(screen.getByRole('button', { name: 'Direct', exact: true }));
  fireEvent.click(screen.getByRole('tab', { name: 'Торренты' }));
  act(() => {
    launch.onStart();
    void launch.local.start(async () => ({
      kind: 'magnet',
      value: `magnet:?xt=urn:btih:${'a'.repeat(40)}`,
    }));
  });
  await waitFor(() => expect(launch.local.snapshot?.state).toBe('awaiting_file'));
  expect(app.posts).toHaveLength(0);
  expect(filePickerMounts).toBe(0);
  await act(async () =>
    resolve({
      entries: [
        {
          mediaRef,
          sourceRef: 'torrent:torrent_session_abcdefghijklmnopqrstuv',
          episode: { seasonNumber: 1, episodeNumber: 2 },
          positionSeconds: 47,
          durationSeconds: 100,
          updatedAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await waitFor(() => expect(players.find((p) => p.isConnected)?.descriptor).toBeDefined());
  await act(async () => {});
  expect(app.posts[0].fileRef).toBe(app.second);
  expect(app.posts[1].target.positionSeconds).toBe(47);
  expect(filePickerMounts).toBe(0);
  const player = players.find((p) => p.isConnected)!;
  act(() => player.emit(52, null, 'paused'));
  await waitFor(() => expect(app.accountWrites.at(-1)?.positionSeconds).toBe(52));
  expect(app.accountWrites.at(-1)).toEqual({
    sourceRef: 'local-torrent',
    episode: { seasonNumber: 1, episodeNumber: 2 },
    positionSeconds: 52,
    durationSeconds: 100,
  });
  act(() => app.changeAuth({ ...alice, user: { ...alice.user, email: 'bob@example.test' } }));
  expect(history.session).toBeNull();
  expect(document.querySelector('yane-player')).toBeNull();
});

test.each([false, true])(
  'logout waits for final confirmed progress behind an in-flight account write (closed=%s)',
  async (closed) => {
    let release!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = fixture({ auth: alice, writeGate });
    await waitFor(() => expect(history.status).toBe('ready'));
    const player = await startLocal();
    await waitFor(() => expect(app.accountWrites.length).toBeGreaterThan(0));
    act(() => player.emit(36));
    if (closed) act(() => history.endSession());
    let finished = false;
    let loggingOut!: Promise<void>;
    act(() => {
      loggingOut = history.prepareForLogout().then(() => {
        finished = true;
      });
    });
    await act(async () => {});
    expect(finished).toBe(false);
    expect(app.requests).toContain('/v1/controllers/current');
    act(() => player.emit(99));
    await act(async () => {
      release();
      await loggingOut;
    });
    expect(app.accountWrites.at(-1)?.positionSeconds).toBe(36);
    if (closed) expect(history.session).toBeNull();
    else expect(history.session).toMatchObject({ positionSeconds: 36, state: 'paused' });
    await act(async () => {
      app.changeAuth(guest);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(history.session).toBeNull();
    expect(history.continueWatchingEntries).toHaveLength(0);
  },
);
