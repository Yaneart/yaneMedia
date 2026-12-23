import { Link } from 'react-router';

import { createReviewPath } from '@/shared/routing/routes';
import { MediaLink, ResponsiveMediaPoster } from '@/entities/media';
import type { OwnReviewSummary, ReviewSummary } from '@/entities/review';
import { ReviewSpoiler } from '@/features/review-spoiler';
import { Feedback, StarIcon } from '@/shared';
import { formatReviewDate } from '../model/profileActivityPresentation';

export function PublicProfileReviewCard({ review }: { review: ReviewSummary | OwnReviewSummary }) {
  const isModerationHidden =
    'publicationState' in review && review.publicationState === 'moderation-hidden';

  return (
    <article className="flex min-w-0 gap-4 rounded-control border border-context-border/80 bg-surface/45 p-4 shadow-sm sm:gap-5">
      <MediaLink
        mediaRef={review.media.mediaRef}
        summary={review.media}
        aria-label={`Открыть ${review.media.title}`}
        className="hidden w-24 shrink-0 sm:block"
      >
        <div className="relative aspect-2/3 overflow-hidden rounded-control border border-context-border bg-surface-elevated">
          <ResponsiveMediaPoster media={review.media} sizes="6rem" />
        </div>
      </MediaLink>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-caption text-text-secondary">
          <MediaLink
            mediaRef={review.media.mediaRef}
            summary={review.media}
            className="min-w-0 truncate font-semibold text-accent-text hover:underline"
          >
            {review.media.title}
          </MediaLink>
          {review.rating !== null && (
            <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-text-primary">
              <StarIcon className="size-4 text-watermark" aria-hidden="true" />
              {review.rating}/10
            </span>
          )}
          <time dateTime={review.createdAt}>{formatReviewDate(review.createdAt)}</time>
        </div>

        <h3 className="mt-2 text-lg font-semibold leading-snug text-text-primary">
          <Link
            to={createReviewPath(review.reviewId)}
            className="outline-none hover:text-accent-text hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-action/20"
          >
            {review.title}
          </Link>
        </h3>

        {isModerationHidden && (
          <Feedback className="mt-3">Рецензия скрыта модерацией. Её видите только вы.</Feedback>
        )}

        {!isModerationHidden && (
          <ReviewSpoiler
            reviewId={review.reviewId}
            hidden={review.bodyState === 'spoiler-hidden'}
            content={review.excerpt}
            variant="summary"
          />
        )}

        <Link
          to={createReviewPath(review.reviewId)}
          className="mt-3 inline-flex min-h-8 items-center text-sm font-semibold text-accent-text outline-none hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-action/20"
        >
          Читать рецензию
        </Link>
      </div>
    </article>
  );
}
