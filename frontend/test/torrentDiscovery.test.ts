import { afterEach, describe, expect, mock, test } from 'bun:test';
import { getTorrentCandidates, resetTorrentClientScope } from '../src/entities/torrent-session';
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  resetTorrentClientScope();
});

describe('torrent API boundary', () => {
  test.each(['JacRed', 'Knaben'])('searches %s by canonical media and episode', async (catalog) => {
    const calls: Array<[string, RequestInit]> = [];
    const mediaRef = 'work_0b02a880-8fdd-43b6-92f2-7a093d9eab60';
    const candidateRef = 'candidate_abcdefghijklmnopqrstuvwx';
    const candidate = {
      candidateRef,
      title: 'Example S01E02 1080p',
      tracker: 'Indexer',
      stale: false,
      catalog,
      size: 1234,
      seeders: 8,
      publishedAt: null,
      score: 90,
      reasons: ['episode_match'],
      quality: 'WEB-DL',
      resolution: '1080p',
      voice: null,
      studio: null,
      russianSubtitles: false,
      season: 1,
      episode: 2,
      ageDays: null,
    };
    globalThis.fetch = mock(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return Response.json({
        data: { mediaRef, candidates: [candidate], degraded: false, expiresInSeconds: 600 },
      });
    }) as typeof fetch;
    const results = await getTorrentCandidates(mediaRef, 1, 2, new AbortController().signal);
    expect(results.candidates[0].candidateRef).toBe(candidateRef);
    expect(results.candidates[0].stale).toBe(false);
    expect(results.candidates[0].catalog).toBe(catalog);
    expect(results.expiresAt).toBeGreaterThan(Date.now());
    expect(calls[0][0]).toContain(`season=1&episode=2`);
  });

  test('rejects malformed discovery results', async () => {
    globalThis.fetch = mock(async () =>
      Response.json({
        data: {
          mediaRef: 'work_0b02a880-8fdd-43b6-92f2-7a093d9eab60',
          candidates: [{ candidateRef: 'https://tracker.example/download' }],
          degraded: false,
          expiresInSeconds: 600,
        },
      }),
    ) as typeof fetch;
    await expect(
      getTorrentCandidates(
        'work_0b02a880-8fdd-43b6-92f2-7a093d9eab60',
        undefined,
        undefined,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
});
