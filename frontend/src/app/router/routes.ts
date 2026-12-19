export const routePaths = {
  home: '/',
  kids: '/kids',
  kidsMedia: '/kids/media/:mediaRef',
  search: '/search',
  movies: '/movies',
  series: '/series',
  anime: '/anime',
  releases: '/releases',
  schedule: '/schedule',
  editorialPicks: '/collections/editorial-picks',
  media: '/media/:mediaRef',
  room: '/media/:mediaRef/room/:roomCode',
  favorites: '/favorites',
  history: '/history',
  profile: '/profile',
  admin: '/admin',
  publicProfile: '/u/:handle',
  review: '/reviews/:reviewId',
  login: '/login',
  register: '/register',
  verifyEmail: '/verify-email',
  forgotPassword: '/forgot-password',
  resetPassword: '/reset-password',
  notFound: '*',
} as const;

export function createMediaPath(mediaRef: string, roomCode?: string) {
  return (
    '/media/' +
    encodeURIComponent(mediaRef) +
    (roomCode ? '/room/' + encodeURIComponent(roomCode) : '')
  );
}

export function createPublicProfilePath(handle: string): string {
  return `/u/${encodeURIComponent(handle)}`;
}

export function createReviewPath(reviewId: string): string {
  return `/reviews/${encodeURIComponent(reviewId)}`;
}
