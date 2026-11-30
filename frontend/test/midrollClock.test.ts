import { expect, test } from 'bun:test';
import { createMidrollClock } from '../src/entities/playback-ads/midrollClock';

test('counts 30 minutes of active playback across pauses, seeks, speeds and replacements', () => {
  const clock = createMidrollClock();
  const sample = (position: number, seconds: number, revision = 'a', rate = 1) =>
    clock.sample({ revision, position, rate }, 1800, seconds * 1000);

  expect(sample(400, 0)).toBe(false);
  expect(sample(1000, 600)).toBe(false);
  clock.suspend();
  expect(sample(1000, 900)).toBe(false);
  expect(sample(1099, 999)).toBe(false);
  expect(sample(1600, 1000)).toBe(false);
  expect(sample(1800, 1200)).toBe(false);
  expect(sample(1900, 1201, 'b', 2)).toBe(false);
  expect(sample(3700, 2101, 'b', 2)).toBe(false);
  expect(sample(3702, 2102, 'b', 2)).toBe(true);

  clock.finish(true);
  expect(sample(3702, 2202, 'b', 2)).toBe(false);
  expect(sample(7300, 4001, 'b', 2)).toBe(false);
  expect(sample(7302, 4002, 'b', 2)).toBe(true);
});

test('an unavailable break keeps accrued time and retries after more active playback', () => {
  const clock = createMidrollClock();
  const sample = (seconds: number) =>
    clock.sample({ revision: 'a', position: seconds, rate: 1 }, 60, seconds * 1000);

  expect(sample(0)).toBe(false);
  expect(sample(60)).toBe(true);
  clock.finish(false);
  expect(sample(60)).toBe(false);
  expect(sample(64)).toBe(false);
  expect(sample(65)).toBe(true);
});
