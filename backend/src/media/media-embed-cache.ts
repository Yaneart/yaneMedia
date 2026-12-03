import type { ProviderFailure, ResponseMeta } from '@media-engine/core';
import type { MediaAvailabilityDto, MediaSourceOptionDto } from './dto/media-availability.dto';

const MAX_TITLES = 500;
const MAX_AGE_MS = 24 * 60 * 60_000;

type EmbedEntry = { source: MediaSourceOptionDto; checkedAt: number };
type Failure = Pick<ProviderFailure, 'provider' | 'code' | 'retryable'>;

export class MediaEmbedCache {
  private readonly titles = new Map<string, Map<string, EmbedEntry>>();

  complete(mediaRef: string, availability: MediaAvailabilityDto, meta?: ResponseMeta) {
    if (meta && !meta.cached) {
      const entries = this.titles.get(mediaRef) ?? new Map<string, EmbedEntry>();
      const checkedAt = Date.parse(availability.checkedAt);
      if (Number.isFinite(checkedAt)) {
        for (const provider of meta.providers.successful) {
          if ((entries.get(provider)?.checkedAt ?? 0) > checkedAt) continue;
          const sources = availability.sources.filter(
            (source) =>
              source.provider === provider &&
              source.kind === 'embed' &&
              source.browserSupported &&
              !source.expiresAt &&
              (source.availability === 'available' || source.availability === 'unknown'),
          );
          const source = sources.find((item) => !item.translation) ?? sources.at(0);
          if (source) entries.set(provider, { source, checkedAt });
          else entries.delete(provider);
        }
        for (const failure of meta.providers.failed) {
          if (!failure.retryable && (entries.get(failure.provider)?.checkedAt ?? 0) <= checkedAt) {
            entries.delete(failure.provider);
          }
        }
      }
      this.titles.delete(mediaRef);
      if (entries.size) this.titles.set(mediaRef, entries);
      const oldest = this.titles.keys().next().value;
      if (oldest !== undefined && this.titles.size > MAX_TITLES) this.titles.delete(oldest);
    }

    const restored = this.restore(mediaRef, meta?.providers.failed ?? []);
    if (!restored) return availability;
    const present = new Set(availability.sources.map(({ provider }) => provider));
    return {
      ...availability,
      sources: [
        ...availability.sources,
        ...restored.sources.filter(({ provider }) => !present.has(provider)),
      ],
    };
  }

  restore(mediaRef: string, failures: readonly Failure[]): MediaAvailabilityDto | undefined {
    const entries = this.titles.get(mediaRef);
    if (!entries) return;
    const now = Date.now();
    const sources = failures.flatMap(({ provider, retryable }) => {
      const entry = entries.get(provider);
      return retryable && entry && now - entry.checkedAt < MAX_AGE_MS
        ? [{ ...entry.source, availability: 'unknown' as const }]
        : [];
    });

    if (sources.length) {
      return {
        sources,
        episodes: [],
        checkedAt: new Date(now).toISOString(),
        degraded: true,
        hasExpiredSources: false,
      };
    }
  }
}
