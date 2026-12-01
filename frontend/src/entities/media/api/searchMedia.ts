import { apiRequest } from '@/shared/api';

import { mapMediaSummary } from './mapMediaSummary';
import type { MediaSummary, MediaType } from '../model/media';
import type { MediaSummaryDto } from './mediaSummaryDto';

export async function searchMedia(
  query: string,
  {
    type,
    genre,
    country,
    year,
    minimumRating,
    offset,
    limit,
    signal,
  }: {
    type?: MediaType;
    genre?: string;
    country?: string;
    year?: number;
    minimumRating?: number;
    offset?: number;
    limit?: number;
    signal?: AbortSignal;
  } = {},
): Promise<MediaSummary[]> {
  const searchParams = new URLSearchParams();
  const title = query.trim();

  if (title) {
    searchParams.set('query', title);
  }

  if (type) {
    searchParams.set('type', type);
  }

  if (genre) {
    searchParams.set('genre', genre);
  }

  if (country) {
    searchParams.set('country', country);
  }

  if (year !== undefined) {
    searchParams.set('year', String(year));
  }

  if (minimumRating !== undefined) {
    searchParams.set('minimumRating', String(minimumRating));
  }

  if (offset !== undefined) {
    searchParams.set('offset', String(offset));
  }

  if (limit !== undefined) {
    searchParams.set('limit', String(limit));
  }

  const media = await apiRequest<MediaSummaryDto[]>(`/media/search?${searchParams.toString()}`, {
    signal,
  });

  return media.map(mapMediaSummary);
}
