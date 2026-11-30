type PlaybackSample = {
  revision: string;
  position: number;
  rate: number;
};

export function createMidrollClock() {
  let previous: (PlaybackSample & { at: number }) | undefined;
  let watched = 0;
  let retryAt = 0;

  return {
    sample(current: PlaybackSample, intervalSeconds: number, now = performance.now()) {
      if (
        previous?.revision === current.revision &&
        previous.rate === current.rate &&
        previous.position === current.position
      )
        return false;

      if (previous?.revision === current.revision && previous.rate === current.rate) {
        const advanced = (current.position - previous.position) / current.rate;
        const elapsed = (now - previous.at) / 1000;
        // Native time updates can be slightly early. Reject discontinuities such as seeks.
        if (advanced > 0 && advanced <= elapsed + 0.25) watched += advanced;
      }
      previous = { ...current, at: now };
      return watched >= Math.max(intervalSeconds, retryAt);
    },
    suspend() {
      previous = undefined;
    },
    finish(played: boolean) {
      previous = undefined;
      if (played) {
        watched = 0;
        retryAt = 0;
      } else {
        retryAt = watched + 5;
      }
    },
  };
}
