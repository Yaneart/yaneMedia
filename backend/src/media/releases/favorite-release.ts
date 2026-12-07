type FavoriteReleaseDetails = { date?: string; title: string; posterUrl?: string };

export type FavoriteRelease = FavoriteReleaseDetails &
  ({ type: 'movie' } | { type: 'episode'; season?: number; episode: number });
