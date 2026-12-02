const moscowDayFormat = new Intl.DateTimeFormat('sv-SE', {
  dateStyle: 'short',
  timeZone: 'Europe/Moscow',
});

function scheduleDay(value?: string) {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const timestamp = value.includes('T') ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) ? moscowDayFormat.format(timestamp) : '';
}

export function groupScheduleByDay<T extends { nextEpisodeAt?: string; releaseDate?: string }>(
  items: readonly T[],
) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const day = scheduleDay(item.nextEpisodeAt ?? item.releaseDate);
    const group = groups.get(day);
    if (group) group.push(item);
    else groups.set(day, [item]);
  }

  return [...groups]
    .sort(([a], [b]) => Number(!a) - Number(!b) || a.localeCompare(b))
    .map(([day, items]) => ({ day, items }));
}

export function formatReleaseDate(value?: string): string {
  if (!value) return 'Дата уточняется';
  if (/^\d{4}$/.test(value)) return `${value} год`;
  const timeZone = value.includes('T') ? 'Europe/Moscow' : 'UTC';
  const date = new Date(value.length === 7 ? `${value}-01` : value);
  if (!Number.isFinite(date.getTime())) return 'Дата уточняется';
  const yearFormat = new Intl.DateTimeFormat('ru-RU', { year: 'numeric', timeZone });
  return date.toLocaleDateString('ru-RU', {
    ...(value.length === 7 ? {} : { day: 'numeric' }),
    month: 'long',
    ...(yearFormat.format(date) === yearFormat.format(new Date()) ? {} : { year: 'numeric' }),
    timeZone,
  });
}
