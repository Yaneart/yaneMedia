import type { FavoriteRelease } from '../media/releases/favorite-release';
import type { ReleaseReminderKind } from './release-notification.entity';

const releaseDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Moscow',
  dateStyle: 'short',
});

export function getReleaseReminder(release: FavoriteRelease, now: Date) {
  const date = release.date;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
  const timestamp = Date.parse(date);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date)
    return;
  const days = (timestamp - Date.parse(releaseDay.format(now))) / 86_400_000;
  let event: ReleaseReminderKind;
  if (release.type === 'movie' && days === 3) event = 'movie-soon';
  else if (release.type === 'movie' && days === 0) event = 'movie-today';
  else if (release.type === 'episode' && days === 1) event = 'episode-tomorrow';
  else return;

  const season = release.type === 'episode' ? (release.season ?? null) : null;
  const episode = release.type === 'episode' ? release.episode : null;
  const eventKey = episode === null ? event : `${event}:${season ?? 0}:${episode}`;
  return {
    event,
    eventKey,
    date,
    title: release.title.slice(0, 320),
    posterUrl: release.posterUrl?.slice(0, 2048) ?? null,
    season,
    episode,
  };
}
