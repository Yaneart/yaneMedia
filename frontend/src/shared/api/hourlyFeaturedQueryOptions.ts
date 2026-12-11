const staleTimeMs = 5 * 60_000;
const backgroundRetryDelayMs = 60_000;

interface FeaturedQuery {
  state: {
    data: { featuredExpiresAt?: string } | undefined;
    dataUpdatedAt: number;
    status: 'pending' | 'error' | 'success';
  };
}

function getRefreshDelay(data: FeaturedQuery['state']['data'], now: number): number | null {
  const expiresAt = Date.parse(data?.featuredExpiresAt ?? '');
  return Number.isFinite(expiresAt) ? Math.max(0, expiresAt - now) : null;
}

export const hourlyFeaturedQueryOptions = {
  staleTime: ({ state }: FeaturedQuery) => {
    const delay = getRefreshDelay(state.data, state.dataUpdatedAt);
    return delay === null ? staleTimeMs : Math.min(staleTimeMs, delay);
  },
  refetchInterval: ({ state }: FeaturedQuery) => {
    if (state.data === undefined) return false;
    if (state.status === 'error') return backgroundRetryDelayMs;

    const delay = getRefreshDelay(state.data, Date.now());
    return delay !== null && delay > 0 ? delay : false;
  },
  refetchOnWindowFocus: ({ state }: FeaturedQuery) =>
    state.status !== 'error' && getRefreshDelay(state.data, Date.now()) === 0,
};
