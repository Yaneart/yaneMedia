import { getReleaseReminder } from '../../src/release-notifications/release-reminder';
import { parseInboxCursor } from '../../src/release-notifications/inbox-cursor';

const now = new Date('2026-12-06T21:15:00Z'); // 7 December in Moscow.

describe('release reminder dates', () => {
  it.each([
    ['2026-12-10', 'movie-soon'],
    ['2026-12-07', 'movie-today'],
  ])('matches a film premiere on %s', (date, event) => {
    expect(getReleaseReminder({ type: 'movie', title: 'Film', date }, now)).toMatchObject({
      event,
      eventKey: event,
      date,
    });
  });

  it('uses the episode identity when the date moves', () => {
    const episode = { type: 'episode', title: 'Series', season: 2, episode: 5 } as const;
    expect(getReleaseReminder({ ...episode, date: '2026-12-08' }, now)?.eventKey).toBe(
      'episode-tomorrow:2:5',
    );
    expect(getReleaseReminder({ ...episode, date: '2026-12-09' }, now)).toBeUndefined();
    expect(
      getReleaseReminder({ ...episode, date: '2026-12-09' }, new Date('2026-12-08T12:00Z'))
        ?.eventKey,
    ).toBe('episode-tomorrow:2:5');
  });

  it('skips partial, invalid, and out-of-window dates', () => {
    for (const date of [
      undefined,
      '2026-12',
      '2026-12-06',
      '2026-12-08',
      '2026-12-09',
      '2026-12-11',
    ]) {
      expect(getReleaseReminder({ type: 'movie', title: 'Film', date }, now)).toBeUndefined();
    }
    expect(
      getReleaseReminder(
        { type: 'movie', title: 'Film', date: '2027-02-29' },
        new Date('2027-03-01T08:00Z'),
      ),
    ).toBeUndefined();
  });
});

describe('release inbox cursor', () => {
  const id = '7f78bdb2-6713-43d2-85e4-12be3afcb434';

  it('retains the exact database timestamp', () => {
    const timestamp = '2026-12-07T17:59:06.123456Z';
    expect(parseInboxCursor(`${timestamp}_${id}`)).toEqual({ timestamp, id });
  });

  it.each([
    '',
    '0000-01-01T00:00:00.000000Z',
    '2026-02-30T17:59:06.123456Z',
    '2026-12-07T24:00:00.000000Z',
  ])('rejects invalid boundary %s', (timestamp) => {
    expect(() => parseInboxCursor(`${timestamp}_${id}`)).toThrow('Invalid notification cursor');
  });
});
