import { useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { useAuth } from '@/entities/auth';
import type { MediaSummary } from '@/entities/media';
import type { PrivateProfile, PublicProfile } from '@/entities/profile';
import {
  deleteRating,
  upsertRating,
  type Rating,
  type RatingSummary,
  type RatingValue,
} from '@/entities/rating';
import {
  invalidateAfterSocialMutation,
  ownRatingQueryOptions,
  privateProfileQueryOptions,
  ratingSummaryQueryOptions,
  socialQueryKeys,
} from '@/features/social-data';
import {
  describeSocialAccessError,
  SocialLoginLink,
  useRestoreSocialAction,
} from '@/features/social-access';
import { ApiClientError } from '@/shared/api';
import { Button, Popover, StarIcon } from '@/shared';
import type { InfiniteData } from '@tanstack/react-query';
import type { ProfileRatingPage } from '@/entities/profile';
import {
  applyRatingPageChange,
  applyRatingSummaryChange,
  createOptimisticRating,
} from '../model/ratingOptimistic';

const ratingValues = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

type RatingMutation = { value: RatingValue | null };
type CacheSnapshot = Array<[QueryKey, unknown]>;

function getMutationError(error: Error): string {
  const accessError = describeSocialAccessError(
    error,
    'Не удалось сохранить оценку. Предыдущее значение восстановлено.',
  );
  return accessError.kind === 'other'
    ? accessError.message
    : `${accessError.message} Предыдущее значение восстановлено.`;
}

export type UserRatingProps = {
  media: MediaSummary;
  className?: string;
  embedded?: boolean;
  compact?: boolean;
};

export function UserRating({
  media,
  className = '',
  embedded: isEmbedded = false,
  compact = false,
}: UserRatingProps) {
  const embedded = isEmbedded || compact;
  const [isOpen, setIsOpen] = useState(false);
  const { state: authState, setGuest, refresh } = useAuth();
  const queryClient = useQueryClient();
  const fieldsetRef = useRef<HTMLFieldSetElement>(null);
  const accountKey = authState.status === 'authenticated' ? authState.user.email : null;

  const summaryQuery = useQuery(ratingSummaryQueryOptions(media.mediaRef));
  const { data: profile } = useQuery({
    ...privateProfileQueryOptions(accountKey ?? 'inactive'),
    enabled: accountKey !== null,
  });
  const ownRatingQuery = useQuery({
    ...ownRatingQueryOptions(accountKey ?? 'inactive', media.mediaRef),
    enabled: accountKey !== null,
  });

  const mutation = useMutation<Rating | null, Error, RatingMutation, CacheSnapshot>({
    mutationFn: ({ value }) =>
      value === null
        ? deleteRating(media.mediaRef).then(() => null)
        : upsertRating(media.mediaRef, value),
    onMutate: async ({ value }) => {
      if (!accountKey) return [];

      await Promise.all([
        queryClient.cancelQueries({ queryKey: socialQueryKeys.privateRoot(accountKey) }),
        queryClient.cancelQueries({
          queryKey: socialQueryKeys.ratingSummary(media.mediaRef),
          exact: true,
        }),
      ]);

      const handle = profile?.handle;
      const keys = [
        socialQueryKeys.rating(media.mediaRef, accountKey),
        socialQueryKeys.ratingSummary(media.mediaRef),
        socialQueryKeys.privateProfile(accountKey),
        socialQueryKeys.ownRatings(accountKey),
        ...(handle
          ? [socialQueryKeys.publicProfile(handle), socialQueryKeys.publicRatings(handle)]
          : []),
      ];
      const snapshot = keys.map(
        (queryKey) => [queryKey, queryClient.getQueryData(queryKey)] as [QueryKey, unknown],
      );
      const previous =
        queryClient.getQueryData<Rating | null>(
          socialQueryKeys.rating(media.mediaRef, accountKey),
        ) ?? null;
      const optimistic = createOptimisticRating({
        media,
        previous,
        nextValue: value,
        changedAt: new Date().toISOString(),
      });
      const countDelta =
        previous === null ? (optimistic === null ? 0 : 1) : optimistic === null ? -1 : 0;

      queryClient.setQueryData(socialQueryKeys.rating(media.mediaRef, accountKey), optimistic);
      queryClient.setQueryData<RatingSummary>(
        socialQueryKeys.ratingSummary(media.mediaRef),
        (current) => applyRatingSummaryChange(current, previous?.value ?? null, value),
      );
      queryClient.setQueryData<PrivateProfile>(
        socialQueryKeys.privateProfile(accountKey),
        (current) =>
          current && {
            ...current,
            counts: { ...current.counts, ratings: current.counts.ratings + countDelta },
          },
      );
      queryClient.setQueryData<InfiniteData<ProfileRatingPage>>(
        socialQueryKeys.ownRatings(accountKey),
        (current) => applyRatingPageChange(current, optimistic, media),
      );

      if (handle) {
        queryClient.setQueryData<PublicProfile>(socialQueryKeys.publicProfile(handle), (current) =>
          current && current.counts.ratings !== null
            ? {
                ...current,
                counts: { ...current.counts, ratings: current.counts.ratings + countDelta },
              }
            : current,
        );
        if (profile.visibility.ratings) {
          queryClient.setQueryData<InfiniteData<ProfileRatingPage>>(
            socialQueryKeys.publicRatings(handle),
            (current) => applyRatingPageChange(current, optimistic, media),
          );
        }
      }

      return snapshot;
    },
    onSuccess: (rating) => {
      if (!accountKey) return;
      queryClient.setQueryData(socialQueryKeys.rating(media.mediaRef, accountKey), rating);
    },
    onError: (error, _variables, snapshot) => {
      snapshot?.forEach(([queryKey, data]) => queryClient.setQueryData(queryKey, data));
      if (error instanceof ApiClientError && error.status === 401) setGuest();
    },
    onSettled: async () => {
      if (!accountKey) return;
      const currentProfile = queryClient.getQueryData<PrivateProfile>(
        socialQueryKeys.privateProfile(accountKey),
      );
      await invalidateAfterSocialMutation(queryClient, {
        type: 'rating',
        accountKey,
        handle: currentProfile?.handle,
        mediaRef: media.mediaRef,
      });
    },
  });

  const currentValue = ownRatingQuery.data?.value ?? null;
  useRestoreSocialAction(
    'rating',
    () => {
      if (compact) setIsOpen(true);
      else fieldsetRef.current?.querySelector('input')?.focus();
    },
    authState.status === 'authenticated' && !ownRatingQuery.isPending,
  );

  useEffect(() => {
    if (!compact || !isOpen) return;
    const frame = requestAnimationFrame(() => {
      const fieldset = fieldsetRef.current;
      (
        fieldset?.querySelector<HTMLInputElement>('input:checked') ??
        fieldset?.querySelector<HTMLInputElement>('input')
      )?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [compact, isOpen, ownRatingQuery.isPending]);

  const panel = (
    <section
      aria-label="Оценка yaneMedia"
      className={[
        compact
          ? 'space-y-3'
          : embedded
            ? 'relative grid grid-cols-1 gap-3 overflow-hidden rounded-control border border-context-border bg-surface/70 p-3 shadow-sm sm:p-4'
            : 'rounded-card border border-context-border bg-surface-elevated p-4 sm:p-5',
        compact ? '' : className,
      ].join(' ')}
    >
      <div
        className={
          embedded
            ? 'flex min-w-0 items-start justify-between gap-3'
            : 'flex items-start justify-between gap-4'
        }
      >
        <div className={embedded ? 'min-w-0' : ''}>
          <h2
            className={`flex items-center gap-2 font-semibold text-text-primary ${embedded ? 'text-sm' : 'text-base'}`}
          >
            <StarIcon
              className={embedded ? 'size-4 text-action' : 'size-5 text-action'}
              aria-hidden="true"
            />
            Оценка yaneMedia
          </h2>
          {!embedded && (
            <p className="mt-1 text-sm text-text-secondary">
              {summaryQuery.data?.average === null
                ? 'Пока нет оценок'
                : summaryQuery.data
                  ? `${summaryQuery.data.average.toFixed(1)} из 10 · ${summaryQuery.data.count}`
                  : summaryQuery.isError
                    ? 'Общий рейтинг временно недоступен'
                    : 'Загружаем общий рейтинг…'}
            </p>
          )}
        </div>
        {currentValue !== null && (
          <span
            className={`shrink-0 rounded-pill border border-action/20 bg-action/10 font-semibold text-action ${embedded ? 'px-3 py-1.5 text-sm' : 'px-3 py-1 text-sm'}`}
          >
            {currentValue}/10
          </span>
        )}
      </div>

      {authState.status === 'guest' ? (
        <p className={`${embedded ? '' : 'mt-4'} text-sm text-text-secondary`}>
          <SocialLoginLink
            intent="rating"
            className="font-semibold text-action underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/20"
          >
            Войдите
          </SocialLoginLink>{' '}
          и поставьте свою оценку.
        </p>
      ) : authState.status === 'error' ? (
        <div className={`${embedded ? '' : 'mt-4'} flex flex-wrap items-center gap-2`}>
          <p role="alert" className="text-sm text-error">
            Не удалось проверить сессию.
          </p>
          <Button
            variant="secondary"
            size="small"
            onClick={() => void refresh()}
            className={embedded ? 'hover:ring-2 hover:ring-watermark/35' : ''}
          >
            Повторить
          </Button>
        </div>
      ) : authState.status === 'loading' || ownRatingQuery.isPending ? (
        <p className={`${embedded ? '' : 'mt-4'} text-sm text-text-secondary`} aria-live="polite">
          Загружаем вашу оценку…
        </p>
      ) : ownRatingQuery.isError ? (
        <div
          className={`${embedded ? '' : 'mt-4'} flex flex-wrap items-center justify-between gap-2`}
        >
          <p className="text-sm text-danger" role="alert">
            Не удалось загрузить вашу оценку.
          </p>
          <Button
            variant="secondary"
            size="small"
            onClick={() => void ownRatingQuery.refetch()}
            className={embedded ? 'hover:ring-2 hover:ring-watermark/35' : ''}
          >
            Повторить
          </Button>
        </div>
      ) : (
        <div className={embedded ? 'min-w-0' : ''}>
          <fieldset
            ref={fieldsetRef}
            className={embedded ? 'min-w-0' : 'mt-4'}
            disabled={mutation.isPending}
          >
            <legend className="text-sm font-medium text-text-primary">
              {currentValue === null ? 'Вы ещё не оценили' : `Ваша оценка: ${currentValue} из 10`}
            </legend>
            <div
              className={
                compact
                  ? 'mt-2 grid grid-cols-5 gap-2'
                  : embedded
                    ? 'mt-2 grid w-full grid-cols-5 gap-2 sm:grid-cols-10'
                    : 'mt-2 grid grid-cols-5 gap-2 sm:grid-cols-10 xl:grid-cols-5 2xl:grid-cols-10'
              }
            >
              {ratingValues.map((value) => (
                <label key={value} className="relative cursor-pointer">
                  <input
                    className="peer sr-only"
                    type="radio"
                    name={`rating-${media.mediaRef}`}
                    value={value}
                    checked={currentValue === value}
                    aria-label={`Поставить оценку ${value} из 10 на yaneMedia`}
                    onChange={() => mutation.mutate({ value })}
                  />
                  <span
                    className={`flex items-center justify-center rounded-control border font-semibold text-text-primary transition-[background-color,border-color,box-shadow,transform] hover:border-action/60 hover:bg-control-hover hover:shadow-sm peer-checked:border-action peer-checked:bg-action peer-checked:text-action-text peer-focus-visible:ring-2 peer-focus-visible:ring-action/25 motion-reduce:transition-none ${embedded ? 'min-h-10 w-full border-context-border bg-surface/70 text-sm shadow-sm' : 'min-h-10 border-border bg-control text-sm'}`}
                  >
                    {value}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div
            className={`${embedded ? 'mt-1 border-t border-context-border/60 pt-2' : 'mt-3'} flex min-h-8 items-center justify-between gap-2`}
          >
            <p
              className={
                embedded ? 'text-caption text-text-secondary' : 'text-sm text-text-secondary'
              }
              aria-live="polite"
            >
              {mutation.isPending
                ? 'Сохраняем оценку…'
                : currentValue
                  ? `Вы поставили ${currentValue} из 10`
                  : 'Выберите число от 1 до 10'}
            </p>
            {currentValue !== null && (
              <Button
                variant="ghost"
                size="small"
                disabled={mutation.isPending}
                onClick={() => mutation.mutate({ value: null })}
                className={embedded ? 'hover:bg-watermark/10 hover:text-accent-text' : ''}
              >
                Удалить
              </Button>
            )}
          </div>
          {mutation.isError && (
            <p className="mt-2 text-sm text-danger" role="alert">
              {getMutationError(mutation.error)}
            </p>
          )}
        </div>
      )}
    </section>
  );

  if (!compact) return panel;

  const badgeClassName =
    'inline-flex min-h-9 items-center gap-1.5 rounded-control border border-context-border bg-surface/70 px-2.5 text-caption';
  const summary = summaryQuery.data;

  return (
    <div
      role="group"
      aria-label="Оценки произведения"
      className={`flex min-w-0 flex-wrap items-center gap-2 ${className}`}
    >
      {media.rating && (
        <span className={badgeClassName} title="Рейтинг каталога">
          <StarIcon className="size-3.5 text-action" aria-hidden="true" />
          <span className="sr-only">Каталог</span>
          <span className="font-semibold text-text-primary">{media.rating.value}</span>
          <span className="sr-only">из {media.rating.scale}</span>
        </span>
      )}
      <span
        className={badgeClassName}
        title={
          summaryQuery.isError
            ? 'Общий рейтинг временно недоступен'
            : `Оценок: ${summary?.count ?? 0}`
        }
      >
        <span className="text-text-secondary">yaneMedia</span>
        <span className="font-semibold text-text-primary">
          {summary?.average?.toFixed(1) ?? '—'}
        </span>
        {summary && <span className="text-text-secondary">({summary.count})</span>}
      </span>
      <Popover
        className={media.rating ? '@max-[21rem]/media-page:basis-full' : undefined}
        trigger={currentValue === null ? 'Оценить' : `Ваша: ${currentValue}`}
        triggerLabel={
          currentValue === null ? 'Оценить произведение' : `Изменить оценку ${currentValue} из 10`
        }
        triggerSize="small"
        triggerVariant="secondary"
        triggerClassName="h-9 w-auto px-3 text-caption"
        panelClassName="w-76 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-overlay bg-popover p-4"
        align="start"
        maxPanelHeight={400}
        open={isOpen}
        onOpenChange={setIsOpen}
      >
        {panel}
      </Popover>
    </div>
  );
}
