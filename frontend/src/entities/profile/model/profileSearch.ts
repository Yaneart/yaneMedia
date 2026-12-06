export const maximumProfileSearchInputLength = 100;

export function normalizeProfileSearch(value: string) {
  return value.trim().replace(/\s+/gu, ' ');
}

export function isValidProfileSearch(query: string) {
  const length = Array.from(query).length;
  return query.startsWith('@')
    ? /^@[a-z0-9_]{3,30}$/i.test(query)
    : length >= 2 && length <= 50 && !query.includes('\0');
}
