import { MediaLandscapeArtwork, MediaLink, type MediaSummary } from '@/entities/media';
import { PlayIcon } from '@/shared';

export function KidsHero({ featured }: { featured: MediaSummary }) {
  return (
    <section className="kids-hero home-hero-height" aria-labelledby="kids-featured">
      <div className="kids-hero-art">
        <MediaLandscapeArtwork
          key={featured.mediaRef}
          media={featured}
          variant="hero"
          backdropFit="cover"
          backdropResponsive="hero"
          backdropClassName="object-[55%_38%] sm:object-[center_40%]"
          allowPosterFallback={false}
        />
      </div>
      <div className="kids-hero-overlay home-hero-overlay" />
      <div className="kids-frame mx-auto px-page">
        <div className="kids-hero-copy">
          <h1
            id="kids-featured"
            data-page-heading
            tabIndex={-1}
            className="kids-hero-title line-clamp-2"
          >
            {featured.title}
          </h1>
          {featured.shortDescription && (
            <p className="kids-hero-description line-clamp-3">{featured.shortDescription}</p>
          )}
          <MediaLink kids mediaRef={featured.mediaRef} summary={featured} className="kids-watch">
            <PlayIcon aria-hidden="true" className="size-5" /> Смотреть
          </MediaLink>
        </div>
      </div>
    </section>
  );
}
