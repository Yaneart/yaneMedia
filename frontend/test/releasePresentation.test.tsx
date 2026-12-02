import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register();
const { cleanup, render } = await import('@testing-library/react');
const { ReleasePosterOverlay } = await import('../src/pages/releases/ReleasePosterOverlay');
const { formatReleaseDate, groupScheduleByDay } =
  await import('../src/pages/releases/releasePresentation');
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

describe('release cards', () => {
  test('puts a precise premiere date over a darkened upcoming poster', () => {
    const { container, getByText } = render(<ReleasePosterOverlay date="2027-02" />);
    expect(getByText('Скоро на экране')).toBeTruthy();
    expect(container.querySelector('time')?.dateTime).toBe('2027-02');
    expect(container.textContent).toContain('февраль');
    expect(container.firstElementChild?.className).toContain('absolute inset-0');
  });
  test('labels an episode without repeating its schedule heading date', () => {
    const { container, getByText } = render(<ReleasePosterOverlay kind="episode" />);
    expect(getByText('Новая серия')).toBeTruthy();
    expect(container.querySelector('time')).toBeNull();
  });
  test('labels a calendar premiere without repeating its schedule heading date', () => {
    const { container, getByText } = render(<ReleasePosterOverlay kind="premiere" />);
    expect(getByText('Премьера')).toBeTruthy();
    expect(container.querySelector('time')).toBeNull();
  });
  test('does not invent a precise release date', () => {
    expect(formatReleaseDate('2027')).toBe('2027 год');
    expect(formatReleaseDate(undefined)).toBe('Дата уточняется');
    expect(formatReleaseDate('bad-date')).toBe('Дата уточняется');
  });
});

describe('schedule days', () => {
  test('groups date-only premieres and episodes by Moscow day across page boundaries', () => {
    const firstPage = [
      { releaseDate: '2027-02-08' },
      { releaseDate: '2026-12-09', nextEpisodeAt: '2027-02-08T21:30:00Z' },
    ];
    const secondPage = [{ releaseDate: '2027-02-09' }, { nextEpisodeAt: '2027-02-10' }];

    expect(groupScheduleByDay([...firstPage, ...secondPage])).toEqual([
      { day: '2027-02-08', items: [firstPage[0]] },
      { day: '2027-02-09', items: [firstPage[1], secondPage[0]] },
      { day: '2027-02-10', items: [secondPage[1]] },
    ]);
  });

  test('orders exact days and keeps undated entries together at the end', () => {
    const undated = [{ releaseDate: '2027-02' }, { nextEpisodeAt: 'bad-date' }, {}];
    const first = { releaseDate: '2027-02-08' };
    const second = { releaseDate: '2027-02-09' };

    expect(groupScheduleByDay([second, ...undated, first])).toEqual([
      { day: '2027-02-08', items: [first] },
      { day: '2027-02-09', items: [second] },
      { day: '', items: undated },
    ]);
  });
});
