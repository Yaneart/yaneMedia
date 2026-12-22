import { routePaths } from '@/shared/routing/routes';

const publicPaths = new Set<string>([
  routePaths.home,
  routePaths.search,
  routePaths.movies,
  routePaths.series,
  routePaths.anime,
  routePaths.releases,
  routePaths.schedule,
  routePaths.editorialPicks,
]);

export function getAnalyticsPath(pathname: string) {
  const path = pathname.replace(/\/+$/, '').toLowerCase() || routePaths.home;
  if (publicPaths.has(path) || /^\/media\/[a-z0-9][a-z0-9-]{0,255}$/.test(path)) return path;
  return null;
}
