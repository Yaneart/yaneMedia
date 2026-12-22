// Keep all 128 bits of a UUID in 22 URL-safe characters. Old links still use API IDs.
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function shortId(id: string, prefix = '') {
  const raw = id.slice(prefix.length);
  if (!id.startsWith(prefix) || !uuid.test(raw)) return id;
  const bytes = raw
    .replaceAll('-', '')
    .replace(/../g, (pair) => String.fromCharCode(parseInt(pair, 16)));
  return btoa(bytes).slice(0, 22).replaceAll('+', '-').replaceAll('/', '_');
}

export function fullId(value: string, prefix = '') {
  if (!/^[a-zA-Z0-9_-]{21}[AQgw]$/.test(value)) return value;
  const bytes = atob(value.replaceAll('-', '+').replaceAll('_', '/') + '==');
  const hex = Array.from(bytes, (char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join(
    '',
  );
  return prefix + hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

export function parseRoomInvite(hash: string) {
  const match = /^#join=([a-zA-Z0-9_-]+)[.]([a-zA-Z0-9_-]+)$/.exec(hash);
  if (!match) return null;
  const room = fullId(match[1]);
  const invitation = fullId(match[2]);
  return uuid.test(room) && uuid.test(invitation) ? { room, invitation } : null;
}

export function commentFromHash(hash: string) {
  const id = hash.startsWith('#comment-') ? fullId(hash.slice(9), 'media_comment_') : hash.slice(1);
  return id.startsWith('media_comment_') && uuid.test(id.slice('media_comment_'.length))
    ? id
    : null;
}
