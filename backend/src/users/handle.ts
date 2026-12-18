import { createHash } from 'node:crypto';
import { isUniqueViolation } from '../database/is-unique-violation';

const HANDLE_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

export const HANDLE_PATTERN = /^[a-z0-9_]{3,30}$/;

export const RESERVED_HANDLES = [
  'admin',
  'anime',
  'api',
  'auth',
  'collections',
  'comments',
  'continue-watching',
  'favorites',
  'forgot-password',
  'health',
  'history',
  'login',
  'media',
  'movies',
  'profile',
  'profile-assets',
  'profiles',
  'register',
  'reports',
  'reset-password',
  'reviews',
  'search',
  'series',
  'settings',
  'u',
  'users',
  'verify-email',
] as const;

const reservedHandles = new Set<string>(RESERVED_HANDLES);

export function normalizeHandle(handle: string): string {
  return handle.trim().toLowerCase();
}

export function isHandleAllowed(handle: string): boolean {
  return HANDLE_PATTERN.test(handle) && !reservedHandles.has(handle);
}

export function createModerationHandle(userId: string): string {
  const compactId = userId.replaceAll('-', '');
  if (!/^[a-f0-9]{32}$/i.test(compactId)) {
    throw new Error('User ID must be a UUID');
  }

  let value = BigInt(`0x${compactId}`);
  let encoded = '';
  for (let index = 0; index < 26; index += 1) {
    encoded = HANDLE_ALPHABET[Number(value & 31n)] + encoded;
    value >>= 5n;
  }

  return `u_${encoded}`;
}

const adjectives =
  'amber blue bright calm clear cool coral cosmic crystal dreamy early gentle golden happy hidden indigo jade late little lunar magic misty neon northern pale polar quiet ruby silver silent soft solar starry sunny velvet violet warm wild'.split(
    ' ',
  );
const nouns =
  'aurora bay bird breeze brook cloud comet dawn drift dune echo falcon film forest fox frame glow harbor horizon island lake light lynx meteor moon nova ocean orbit owl panda peak pine planet rain river scene sky snow spark star tide trail wave willow wolf'.split(
    ' ',
  );

export function createInitialHandle(userId: string, attempt = 0): string {
  const compactId = userId.replaceAll('-', '').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(compactId)) throw new Error('User ID must be a UUID');
  const hash = createHash('sha256')
    .update(compactId + ':' + attempt)
    .digest();
  const name =
    adjectives[hash.readUInt16BE(0) % adjectives.length] +
    '_' +
    nouns[hash.readUInt16BE(2) % nouns.length];
  if (attempt === 0) return name;
  const digits = Math.min(attempt + 1, 6);
  return name + String(hash.readUInt32BE(4) % 10 ** digits).padStart(digits, '0');
}

export async function withInitialHandle<T>(
  id: string,
  insert: (handle: string) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await insert(createInitialHandle(id, attempt));
    } catch (error) {
      if (attempt >= 7 || !isUniqueViolation(error, 'users_handle_unique')) throw error;
    }
  }
}
