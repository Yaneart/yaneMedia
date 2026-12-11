import { queryOptions } from '@tanstack/react-query';
import { type MediaSummaryDto, mapMediaSummary } from '@/entities/media';
import { apiRequest, hourlyFeaturedQueryOptions } from '@/shared/api';

export const kidsFeedQuery = queryOptions({
  queryKey: ['media', 'kids'] as const,
  ...hourlyFeaturedQueryOptions,
  queryFn: async ({ signal }) => {
    const feed = await apiRequest<{
      featured: MediaSummaryDto;
      featuredExpiresAt?: string;
      collections: { id: string; title: string; items: MediaSummaryDto[] }[];
    }>('/media/kids', { signal });
    return {
      featured: mapMediaSummary(feed.featured),
      featuredExpiresAt: feed.featuredExpiresAt,
      collections: feed.collections.map((row) => ({
        ...row,
        items: row.items.map(mapMediaSummary),
      })),
    };
  },
});

export const kidsSearchQuery = (title: string) =>
  queryOptions({
    queryKey: ['media', 'kids', 'search', title] as const,
    staleTime: 5 * 60_000,
    gcTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ query: title });
      return (await apiRequest<MediaSummaryDto[]>(`/media/kids/search?${params}`, { signal })).map(
        mapMediaSummary,
      );
    },
  });
