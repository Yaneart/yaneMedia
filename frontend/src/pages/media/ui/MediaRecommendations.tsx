import { useQuery } from '@tanstack/react-query';
import { MediaCard, mapMediaSummary, type MediaSummaryDto } from '@/entities/media';
import { useFavorites } from '@/features/favorite';
import { RestorableContentRow } from '@/features/scroll-restoration';
import { apiRequest } from '@/shared/api';

export function MediaRecommendations({ mediaRef }: { mediaRef: string }) {
  const { isFavorite, isFavoriteUpdating, toggleFavorite, canUpdateFavorites } = useFavorites();
  const { data } = useQuery({
    queryKey: ['media', 'recommendations', mediaRef],
    queryFn: async ({ signal }) => {
      const items = await apiRequest<MediaSummaryDto[]>(
        `/media/${encodeURIComponent(mediaRef)}/recommendations`,
        { signal },
      );
      return items.map(mapMediaSummary);
    },
    staleTime: 5 * 60_000,
    retry: false,
  });

  if (!data?.length) return null;

  return (
    <section aria-labelledby="media-recommendations-heading">
      <h2 id="media-recommendations-heading" className="mb-3 text-heading font-semibold">
        Похожие произведения
      </h2>
      <RestorableContentRow
        scrollKey={`media-recommendations:${mediaRef}`}
        variant="recommendations"
      >
        {data.map((media) => (
          <MediaCard
            key={media.mediaRef}
            media={media}
            isFavorite={isFavorite(media.mediaRef)}
            favoriteDisabled={!canUpdateFavorites || isFavoriteUpdating(media.mediaRef)}
            onFavoriteChange={() => toggleFavorite(media.mediaRef)}
          />
        ))}
      </RestorableContentRow>
    </section>
  );
}
