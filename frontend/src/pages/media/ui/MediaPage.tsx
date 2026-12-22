import { createMediaPath } from '@/shared/routing/routes';
import { useOpeningHistory } from '@/features/opening-history';
import { getAuthAccountKey, useAuth } from '@/entities/auth';
import { Button, EmptyState, ErrorState, Feedback, MediaPageSkeleton } from '@/shared';
import { useEffect } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';

import { useMediaDetails } from '../model/useMediaDetails';
import { useMediaAvailability } from '../model/useMediaAvailability';
import { MediaView } from './MediaView';
import { getAnimeSeasonNavigationTarget } from '../model/animeSeasonNavigation';

function parseEpisodeNumber(value: string | null, minimum = 1): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;

  const episodeNumber = Number(value);
  return Number.isSafeInteger(episodeNumber) && episodeNumber >= minimum
    ? episodeNumber
    : undefined;
}

export function MediaPage({ kids = false }: { kids?: boolean }) {
  const { state: authState } = useAuth();
  const ownerKey =
    authState.status === 'authenticated' ? getAuthAccountKey(authState.user) : authState.status;
  const { mediaRef, roomCode } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const episodeNumber = parseEpisodeNumber(searchParams.get('episode'));
  const seasonNumber = parseEpisodeNumber(searchParams.get('season'), 0);
  const { recordOpening } = useOpeningHistory();

  const {
    result,
    status: detailsStatus,
    hasRefreshError,
    isUpdating,
    retry: retryDetails,
  } = useMediaDetails(mediaRef, kids);
  const media = result?.details ?? null;

  const {
    availability,
    isPending: availabilityPending,
    status: availabilityStatus,
  } = useMediaAvailability(kids ? media?.mediaRef : mediaRef);
  const openingMediaRef = media?.mediaRef;

  useEffect(() => {
    const canonicalSlug = result?.details.slug;
    if (!mediaRef || !canonicalSlug || mediaRef === canonicalSlug) return;
    navigate(
      {
        pathname: (kids ? '/kids' : '') + createMediaPath(canonicalSlug, roomCode),
        search: searchParams.toString(),
      },
      { replace: true },
    );
  }, [kids, mediaRef, navigate, result?.details.slug, roomCode, searchParams]);

  useEffect(() => {
    if (!openingMediaRef) return;

    recordOpening(openingMediaRef);
  }, [openingMediaRef, recordOpening]);

  if (detailsStatus === 'not-found') {
    return (
      <ErrorState
        variant="page"
        eyebrow="Вне каталога"
        title="Произведение не найдено"
        description="Возможно, ссылка устарела или этого произведения ещё нет в медиатеке."
        visualCode="404"
        visualLabel="Нет в каталоге"
        tone="accent"
      />
    );
  }

  if (detailsStatus === 'error') {
    return (
      <ErrorState
        variant="page"
        eyebrow="Связь прервана"
        title="Не удалось загрузить произведение"
        description="Медиатека временно не отвечает. Проверьте подключение и попробуйте снова."
        visualCode="!"
        visualLabel="Сигнал потерян"
        onRetry={retryDetails}
      />
    );
  }

  if (detailsStatus === 'offline') {
    return (
      <EmptyState
        title="Нет подключения к сети"
        description="Загрузим информацию о произведении, когда соединение восстановится."
        className="min-h-[60vh]"
      />
    );
  }

  if (!media) {
    return <MediaPageSkeleton />;
  }

  return (
    <div>
      {hasRefreshError && (
        <Feedback
          tone="error"
          className="mb-4"
          actions={
            <Button size="small" variant="secondary" disabled={isUpdating} onClick={retryDetails}>
              {isUpdating ? 'Обновляем…' : 'Повторить'}
            </Button>
          }
        >
          Не удалось обновить страницу произведения. Показаны сохранённые данные.
        </Feedback>
      )}
      <MediaView
        key={`${media.mediaRef}:${ownerKey}:${seasonNumber ?? ''}:${episodeNumber ?? ''}`}
        media={media}
        kids={kids}
        animeSeasonChain={result?.animeSeasonChain ?? []}
        initialEpisodeNumber={episodeNumber}
        initialSeasonNumber={seasonNumber}
        onAnimeSeasonChange={(seasonNumber) => {
          const target = getAnimeSeasonNavigationTarget(
            result?.animeSeasonChain ?? [],
            seasonNumber,
            media.mediaRef,
          );

          if (target) navigate(`/media/${encodeURIComponent(target)}`);
        }}
        availability={availability}
        availabilityPending={availabilityPending}
        availabilityStatus={availabilityStatus}
      />
    </div>
  );
}
