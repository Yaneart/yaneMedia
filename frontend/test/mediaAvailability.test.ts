import { afterEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { streamMediaAvailability } from '../src/entities/media-source/api/streamMediaAvailability';
import type {
  MediaAvailability,
  MediaSourceOption,
} from '../src/entities/media-source/model/mediaSource';
import { mediaAvailabilityQueryOptions } from '../src/entities/media-source/model/mediaAvailabilityQuery';
import { selectSettledAvailability } from '../src/entities/media-source/model/mediaAvailabilityProgress';
import { getMediaSourcePlaybackIssue } from '../src/entities/media-source/model/mediaSourcePlayback';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function source(id: string, overrides: Partial<MediaSourceOption> = {}): MediaSourceOption {
  return {
    sourceRef: id,
    provider: id,
    kind: 'embed',
    label: id,
    url: `https://player.example/${id}`,
    availability: 'available',
    browserSupported: true,
    ...overrides,
  };
}
function availability(sources: MediaSourceOption[], degraded = false): MediaAvailability {
  return {
    sources,
    episodes: [],
    checkedAt: new Date().toISOString(),
    degraded,
    hasExpiredSources: false,
  };
}

function respondWithEvents(...events: unknown[]) {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  globalThis.fetch = (async () =>
    new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch;
}

test('SSE accepts explicit null and episode sources in order', async () => {
  const progress = mock();
  const episode = {
    episodeNumber: 1,
    sources: [
      source('episode', {
        quality: { label: 'HD', height: 720 },
        translation: { title: 'Original', type: 'original' },
      }),
    ],
  };
  respondWithEvents(
    { state: 'pending', availability: null },
    { state: 'pending', availability: { ...availability([]), episodes: [episode] } },
    { state: 'complete', availability: null },
  );
  await streamMediaAvailability('work_fixture', {}, progress);
  expect(progress).toHaveBeenCalledTimes(3);
  expect(progress.mock.calls[0][0]).toEqual({ state: 'pending', availability: null });
  expect(progress.mock.calls[1][0].availability.episodes[0].sources[0].sourceRef).toBe('episode');
  expect(progress.mock.calls[2][0]).toEqual({ state: 'complete', availability: null });
});

test.each([
  ['Media not found', 'Media not found'],
  ['{"state":"complete","availability":null}', '{"state":"complete","availability":null}'],
  ['first\r\ndata: second', 'first\nsecond'],
  ['', 'Availability stream returned an error.'],
])('SSE error is terminal text even for data %s', async (data, message) => {
  const body = `event: error\r\nid: 1\r\ndata: ${data}\r\n\r\ndata: {"state":"complete","availability":null}\n\n`;
  const cancel = mock();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
    },
    cancel,
  });
  globalThis.fetch = (async () => new Response(stream)) as typeof fetch;
  const progress = mock();
  await expect(streamMediaAvailability('work_fixture', {}, progress)).rejects.toEqual(
    new Error(message),
  );
  expect(progress).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('abort during pending stops the rest of the same chunk', async () => {
  const controller = new AbortController();
  respondWithEvents(
    { state: 'pending', availability: null },
    { state: 'complete', availability: null },
  );
  const reason = new Error('Cancelled during pending');
  const progress = mock(() => controller.abort(reason));
  await expect(
    streamMediaAvailability('work_fixture', { signal: controller.signal }, progress),
  ).rejects.toBe(reason);
  expect(progress).toHaveBeenCalledTimes(1);
});

test.each(['{', ''])('invalid JSON %s rejects the stream before progress', async (data) => {
  globalThis.fetch = (async () =>
    new Response(
      `: keepalive\n\ndata: ${data}\n\ndata: {"state":"complete","availability":null}\n\n`,
    )) as typeof fetch;
  const progress = mock();
  await expect(streamMediaAvailability('work_fixture', {}, progress)).rejects.toThrow(
    'Availability stream returned an invalid JSON payload.',
  );
  expect(progress).not.toHaveBeenCalled();
});

test.each([
  null,
  { state: 'unknown', availability: null },
  {
    state: 'complete',
    availability: {
      ...availability([]),
      sources: [{ ...source('bad'), quality: { label: false } }],
    },
  },
  { state: 'complete' },
  { state: 'complete', availability: false },
  { state: 'pending', availability: {} },
  { state: 'complete', availability: { ...availability([]), episodes: false } },
  { state: 'complete', availability: { ...availability([]), episodes: [{ sources: {} }] } },
  { state: 'complete', availability: { ...availability([]), sources: [null] } },
])('invalid SSE event never reaches progress (%j)', async (event) => {
  respondWithEvents(event);
  const progress = mock();
  await expect(streamMediaAvailability('work_fixture', {}, progress)).rejects.toThrow(
    'Availability stream returned an invalid',
  );
  expect(progress).not.toHaveBeenCalled();
});

test.each([
  ['event: error\ndata: Media not found\n\n', 'Media not found'],
  ['data: {"state":"complete"}\n\n', 'invalid snapshot'],
  ['', 'ended before completion'],
])('pending stays unsettled on %s until reconnect', async (tail, reason) => {
  const client = new QueryClient();
  const options = mediaAvailabilityQueryOptions(client, 'work_fixture');
  const pending = { state: 'pending', availability: availability([source('partial')]) };
  globalThis.fetch = (async () =>
    new Response(`data: ${JSON.stringify(pending)}\n\n${tail}`)) as typeof fetch;
  try {
    await expect(client.fetchQuery({ ...options, retry: false })).rejects.toThrow(reason);
    expect(client.getQueryData(options.queryKey)?.settled).toBe(false);
    respondWithEvents({ state: 'complete', availability: availability([source('fresh')]) });
    const result = await client.fetchQuery({ ...options, retry: false });
    expect(result.settled).toBe(true);
    expect(result.availability.sources.map((item) => item.sourceRef)).toEqual(['fresh']);
  } finally {
    client.clear();
  }
});

test.each([false, true])(
  'degraded final SSE keeps old sources and publishes new providers (old degraded=%s)',
  async (degraded) => {
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
    const options = mediaAvailabilityQueryOptions(client, 'work_fixture');
    client.setQueryData(options.queryKey, {
      availability: availability([source('old')], degraded),
      settled: true,
    });
    respondWithEvents({ state: 'complete', availability: availability([source('new')], true) });
    try {
      const result = await client.fetchQuery({ ...options, staleTime: 0, retry: false });
      expect(result.availability.sources.map((s) => s.sourceRef)).toEqual(['old', 'new']);
      expect(result.availability.degraded).toBe(true);
      expect(result.settled).toBe(true);
    } finally {
      client.clear();
    }
  },
);

test('partial recovery removes only expired links and accepts fresh replacements and restrictions', () => {
  const expired = source('expired', { expiresAt: new Date(Date.now() - 10000).toISOString() });
  const old = availability([expired, source('keep'), source('replace'), source('blocked')]);
  const next = availability(
    [
      source('replace', { url: 'https://player.example/fresh' }),
      source('blocked', { availability: 'region_locked' }),
    ],
    true,
  );
  const result = selectSettledAvailability(old, next);
  expect(result.sources.map((s) => s.sourceRef)).toEqual(['keep', 'replace', 'blocked']);
  expect(result.sources[1]?.url).toBe('https://player.example/fresh');
  expect(result.sources[2]?.availability).toBe('region_locked');
  expect(result.hasExpiredSources).toBe(true);
  expect(result.degraded).toBe(true);
});

test('complete recovery authoritatively removes sources no longer returned', () => {
  const next = availability([source('new')]);
  expect(selectSettledAvailability(availability([source('old')], true), next)).toBe(next);
});

test('partial recovery merges episode sources without mixing different coordinates', () => {
  const current = {
    ...availability([]),
    episodes: [{ seasonNumber: 1, episodeNumber: 1, sources: [source('old')] }],
  };
  const next = {
    ...availability([], true),
    episodes: [
      { seasonNumber: 1, episodeNumber: 1, sources: [source('new')] },
      { seasonNumber: 1, episodeNumber: 2, sources: [source('other')] },
    ],
  };
  const result = selectSettledAvailability(current, next);
  expect(result.episodes.map((e) => e.sources.map((s) => s.sourceRef))).toEqual([
    ['old', 'new'],
    ['other'],
  ]);
});

test('unknown validation permits an attempt but explicit restrictions still block playback', () => {
  expect(getMediaSourcePlaybackIssue(source('unknown', { availability: 'unknown' }))).toBeNull();
  expect(
    getMediaSourcePlaybackIssue(
      source('unsupported', { availability: 'unknown', browserSupported: false }),
    ),
  ).toBe('browser-unsupported');
  expect(
    getMediaSourcePlaybackIssue(source('blocked', { availability: 'temporarily_unavailable' })),
  ).toBe('temporarily-unavailable');
  expect(getMediaSourcePlaybackIssue(source('region', { availability: 'region_locked' }))).toBe(
    'region-locked',
  );
  expect(getMediaSourcePlaybackIssue(source('account', { availability: 'requires_account' }))).toBe(
    'account-required',
  );
});
