import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { act, cleanup, fireEvent, render, screen } = await import('@testing-library/react');
const { TorrentPreparation } = await import('../src/features/torrent-launch/ui/TorrentPreparation');
const { PlaybackSourcePicker } =
  await import('../src/features/source-selection/ui/PlaybackSourcePicker');

afterEach(() => {
  cleanup();
  mock.restore();
});
afterAll(() => GlobalRegistrator.unregister());

function preparationClock() {
  let now = Date.now();
  spyOn(Date, 'now').mockImplementation(() => now);
  const intervals = spyOn(globalThis, 'setInterval');
  return (ms: number) => {
    now += ms;
    const tick = intervals.mock.calls.at(-1)?.[0];
    if (typeof tick !== 'function') throw new Error('Missing preparation timer');
    act(() => {
      tick();
    });
  };
}

test('joining during probing starts at 38% and advances with time', () => {
  const advance = preparationClock();
  render(<TorrentPreparation state="probing" />);
  const bar = screen.getByRole('progressbar', { name: 'Подготовка торрента' });
  expect(bar.getAttribute('aria-valuenow')).toBe('38');
  advance(1500);
  expect(Number(bar.getAttribute('aria-valuenow'))).toBeGreaterThan(38);
});

test('a confirmed stage is retained even if it changes again before the first tick', () => {
  const advance = preparationClock();
  const view = render(<TorrentPreparation state="created" />);
  const bar = screen.getByRole('progressbar');
  const percent = () => Number(bar.getAttribute('aria-valuenow'));
  expect(bar.getAttribute('aria-valuenow')).toBe('0');
  view.rerender(<TorrentPreparation state="preparing" />);
  expect(percent()).toBe(70);
  view.rerender(<TorrentPreparation state="fetching_metadata" />);
  expect(percent()).toBeGreaterThanOrEqual(70);
  advance(1500);
  expect(percent()).toBeGreaterThanOrEqual(70);
  expect(percent()).toBeLessThan(100);
});

test('ready completes the indicator and a new attempt resets it', () => {
  const view = render(<TorrentPreparation state="preparing" />);
  const bar = screen.getByRole('progressbar');
  view.rerender(<TorrentPreparation state="ready" />);
  expect(bar.getAttribute('aria-valuenow')).toBe('100');
  expect(screen.getByText('100%')).toBeDefined();
  expect(bar.querySelector('[style]')?.getAttribute('style')).toContain('inset(-0.1em 0%');
  view.rerender(<TorrentPreparation key="retry" state="created" />);
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0');
});

test('a stalled preparation stays below 100 even after a long wait', () => {
  const advance = preparationClock();
  render(<TorrentPreparation state="preparing" />);
  advance(3_600_000);
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('95');
  expect(screen.queryByText('100%')).toBeNull();
});

test('the streaming-provider loading status is hidden only while browsing torrents', () => {
  render(
    <PlaybackSourcePicker
      embedSources={[]}
      directSources={[]}
      onEmbedSelect={() => {}}
      onDirectSelect={() => {}}
      isLoading
      torrentPanel={() => <div>Раздачи</div>}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Источник' }));
  expect(screen.getByText('Ищем ещё варианты')).toBeDefined();
  fireEvent.click(screen.getByRole('tab', { name: 'Торренты' }));
  expect(screen.queryByText('Ищем ещё варианты')).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Прямое видео' }));
  expect(screen.getByText('Ищем ещё варианты')).toBeDefined();
});
