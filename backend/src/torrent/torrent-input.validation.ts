import { isIP } from 'node:net';

export class TorrentInputError extends Error {}

const invalid = (): never => {
  throw new TorrentInputError('TORRENT_INVALID_INPUT');
};

export function validateMagnet(value: unknown): string {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 4096 || !value.startsWith('magnet:?'))
    return invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return invalid();
  }
  if (url.protocol !== 'magnet:' || url.hash || url.username || url.password) return invalid();
  const entries = [...url.searchParams];
  if (entries.length > 32 || entries.length === 0) return invalid();
  const xt = entries.filter(([key]) => key === 'xt');
  if (xt.length !== 1 || !/^urn:btih:(?:[a-fA-F0-9]{40}|[A-Z2-7a-z2-7]{32})$/.test(xt[0][1]))
    return invalid();
  const trackers = entries.filter(([key]) => key === 'tr');
  if (trackers.length > 20) return invalid();
  for (const [key, raw] of entries) {
    if (!['xt', 'tr', 'dn', 'xl'].includes(key) || !raw) return invalid();
    if (key === 'tr') validateTracker(raw);
  }
  // Discard display names and other optional metadata before returning a locator.
  const params = new URLSearchParams([xt[0], ...trackers]);
  return `magnet:?${params.toString()}`;
}

function validateTracker(raw: string): void {
  if (/\s/.test(raw)) return invalid();
  let tracker: URL;
  try {
    tracker = new URL(raw);
  } catch {
    return invalid();
  }
  if (
    !['udp:', 'http:', 'https:'].includes(tracker.protocol) ||
    !tracker.hostname ||
    isIP(tracker.hostname.replace(/^\[|\]$/g, '')) !== 0 ||
    tracker.hostname === 'localhost' ||
    tracker.hostname.endsWith('.localhost') ||
    tracker.hostname.endsWith('.local') ||
    tracker.username ||
    tracker.password ||
    tracker.hash
  )
    return invalid();
}
