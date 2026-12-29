import { TorrentInputError, validateMagnet } from '../../src/torrent/torrent-input.validation';

const hash = 'a'.repeat(40);
const magnet = `magnet:?xt=urn:btih:${hash}&dn=secret+title&tr=udp%3A%2F%2Ftracker.example.org%3A80`;

describe('torrent input validation', () => {
  it('accepts a bounded btih magnet while removing display names', () => {
    const result = validateMagnet(magnet);
    expect(result).toContain('xt=urn%3Abtih%3A');
    expect(result).toContain('tracker.example.org');
    expect(result).not.toContain('secret');
  });

  it.each([
    `https://example.org/${hash}`,
    `magnet:?xt=urn:btmh:${hash}`,
    `magnet:?xt=urn:btih:${hash}&xs=https%3A%2F%2Fexample.org%2Ffile`,
    `magnet:?xt=urn:btih:${hash}&tr=http%3A%2F%2F127.0.0.1%2Fannounce`,
    `magnet:?xt=urn:btih:${hash}&tr=file%3A%2F%2F%2Fetc%2Fpasswd`,
    `magnet:?xt=urn:btih:${hash}&xt=urn:btih:${hash}`,
  ])('rejects an unsafe magnet', (value) => {
    expect(() => validateMagnet(value)).toThrow(TorrentInputError);
  });
});
