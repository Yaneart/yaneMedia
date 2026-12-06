import type { AnimeSeasonChainEntry, MediaRef } from '@/entities/media';

export function createAnimeSeasonSelectorState(
  chain: readonly AnimeSeasonChainEntry[],
  currentMediaRef: MediaRef,
) {
  const selectedSeason = chain.find((season) => season.mediaRef === currentMediaRef);

  if (!selectedSeason || chain.length <= 1) return null;

  return {
    selectedSeasonNumber: selectedSeason.releaseIndex + 1,
    options: chain.map((release) => {
      const parts = chain.filter(({ number }) => number === release.number);
      const part = parts.findIndex(({ mediaRef }) => mediaRef === release.mediaRef) + 1;
      return {
        number: release.releaseIndex + 1,
        label: `${release.number} сезон${parts.length > 1 ? ` · ${part} часть` : ''}`,
      };
    }),
  };
}

export function getAnimeSeasonNavigationTarget(
  chain: readonly AnimeSeasonChainEntry[],
  selectionNumber: number,
  currentMediaRef: MediaRef,
): string | null {
  const target = chain.find((season) => season.releaseIndex + 1 === selectionNumber);

  return target && target.mediaRef !== currentMediaRef ? target.slug || target.mediaRef : null;
}
