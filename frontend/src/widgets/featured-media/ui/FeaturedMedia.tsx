import { MediaLink, type MediaSummary } from '@/entities/media';
import { PlayIcon } from '@/shared';

export type FeaturedMediaProps = {
  media: MediaSummary;
};

const mediaTypeLabels = {
  movie: 'Фильм',
  series: 'Сериал',
  anime: 'Аниме',
} satisfies Record<MediaSummary['type'], string>;

export function FeaturedMedia({ media }: FeaturedMediaProps) {
  const metadata: string[] = [];

  if (media.year !== undefined) {
    metadata.push(String(media.year));
  }

  if (media.rating) {
    metadata.push(`${media.rating.value} / ${media.rating.scale}`);
  }

  metadata.push(...media.genres.slice(0, 2));

  return (
    <div className="w-full max-w-[38rem] wide:max-w-3xl">
      <div className="mb-4 flex items-center gap-3">
        <span className="rounded-pill border border-hero-search-border bg-hero-search px-3 py-1 text-caption font-semibold text-hero-text backdrop-blur-sm">
          {mediaTypeLabels[media.type]}
        </span>

        <span className="hidden text-caption font-medium tracking-[0.16em] text-hero-text-muted uppercase sm:inline">
          В центре внимания
        </span>
      </div>

      <div className="flex flex-wrap gap-y-1 text-sm text-hero-text-muted">
        {metadata.map((item, index) => (
          <span key={item} className={index > 1 ? 'hidden sm:inline' : ''}>
            {index > 0 && (
              <span className="mx-2" aria-hidden="true">
                •
              </span>
            )}
            {item}
          </span>
        ))}
      </div>

      <h1
        data-page-heading
        tabIndex={-1}
        className="mt-3 max-w-xl text-[clamp(2.25rem,4vw,4.5rem)] leading-[0.98] font-extrabold tracking-[-0.035em] text-hero-text wide:max-w-none wide:text-[clamp(4.5rem,3.75vw,calc(var(--spacing)*23))]"
      >
        {media.title}
      </h1>

      {media.shortDescription && (
        <p className="mt-4 line-clamp-3 max-w-[30rem] text-body text-hero-text-muted md:text-[1.05rem] md:leading-relaxed wide:max-w-[38rem] wide:text-lg">
          {media.shortDescription}
        </p>
      )}

      <div className="mt-7">
        <MediaLink
          mediaRef={media.mediaRef}
          summary={media}
          className={[
            'inline-flex min-h-12 items-center justify-center gap-2 rounded-pill border border-watermark/45 wide:min-h-14',
            'bg-watermark/20 pr-5 pl-2 text-base font-semibold text-hero-text',
            'shadow-[0_8px_24px_rgb(0_0_0/18%)]',
            'transition-[background-color,border-color,color,opacity,transform] duration-200 ease-out',
            'hover:border-watermark/70 hover:bg-watermark/35',
            'active:scale-[0.985] active:duration-75',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action/30',
            'motion-reduce:transform-none motion-reduce:transition-none',
          ].join(' ')}
        >
          <span className="flex size-7 items-center justify-center rounded-full bg-watermark/35 text-white">
            <PlayIcon className="size-4" />
          </span>
          Смотреть
        </MediaLink>
      </div>
    </div>
  );
}
