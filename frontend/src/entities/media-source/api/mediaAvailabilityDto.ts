const sourceKinds = ['embed', 'hls', 'mp4', 'external'] as const;
export type MediaSourceKindDto = (typeof sourceKinds)[number];

const sourceAvailabilities = [
  'available',
  'region_locked',
  'temporarily_unavailable',
  'requires_account',
  'unknown',
] as const;
export type MediaSourceAvailabilityDto = (typeof sourceAvailabilities)[number];

const translationTypes = ['dub', 'voiceover', 'subtitles', 'original', 'unknown'] as const;
export type MediaTranslationTypeDto = (typeof translationTypes)[number];

export interface MediaSourceTranslationDto {
  title: string;
  type: MediaTranslationTypeDto;
  language?: string;
  team?: string;
}

export interface MediaSourceQualityDto {
  label: string;
  height?: number;
}

export interface MediaSourceEpisodeRefDto {
  seasonNumber?: number;
  episodeNumber?: number;
  absoluteEpisodeNumber?: number;
}

export interface MediaSourceOptionDto {
  sourceRef: string;
  provider: string;
  kind: MediaSourceKindDto;
  label: string;
  translation?: MediaSourceTranslationDto;
  quality?: MediaSourceQualityDto;
  episode?: MediaSourceEpisodeRefDto;
  url: string;
  availability: MediaSourceAvailabilityDto;
  browserSupported: boolean;
  expiresAt?: string;
}

export interface MediaAvailabilityEpisodeDto extends MediaSourceEpisodeRefDto {
  title?: string;
  sources: MediaSourceOptionDto[];
}

export interface MediaAvailabilityDto {
  sources: MediaSourceOptionDto[];
  episodes: MediaAvailabilityEpisodeDto[];
  checkedAt: string;
  degraded: boolean;
  hasExpiredSources: boolean;
}

export interface MediaAvailabilityProgressDto {
  availability: MediaAvailabilityDto | null;
  state: 'pending' | 'complete';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf(value: unknown, options: readonly string[]) {
  return typeof value === 'string' && options.includes(value);
}

function optionalString(value: unknown) {
  return value === undefined || typeof value === 'string';
}

function optionalNumber(value: unknown) {
  return value === undefined || Number.isFinite(value);
}

function isEpisodeRef(value: unknown): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    optionalNumber(value.seasonNumber) &&
    optionalNumber(value.episodeNumber) &&
    optionalNumber(value.absoluteEpisodeNumber)
  );
}

function isSource(value: unknown) {
  if (!isRecord(value)) return false;
  const { translation, quality, episode, kind, availability } = value;
  return (
    typeof value.sourceRef === 'string' &&
    typeof value.provider === 'string' &&
    typeof value.label === 'string' &&
    typeof value.url === 'string' &&
    typeof value.browserSupported === 'boolean' &&
    optionalString(value.expiresAt) &&
    isOneOf(kind, sourceKinds) &&
    isOneOf(availability, sourceAvailabilities) &&
    (episode === undefined || isEpisodeRef(episode)) &&
    (quality === undefined ||
      (isRecord(quality) && typeof quality.label === 'string' && optionalNumber(quality.height))) &&
    (translation === undefined ||
      (isRecord(translation) &&
        typeof translation.title === 'string' &&
        isOneOf(translation.type, translationTypes) &&
        optionalString(translation.language) &&
        optionalString(translation.team)))
  );
}

function isSourceList(value: unknown) {
  return Array.isArray(value) && value.every(isSource);
}

export function isMediaAvailabilityProgressDto(
  value: unknown,
): value is MediaAvailabilityProgressDto {
  if (!isRecord(value) || (value.state !== 'pending' && value.state !== 'complete')) return false;
  const { availability } = value;
  return (
    availability === null ||
    (isRecord(availability) &&
      typeof availability.checkedAt === 'string' &&
      typeof availability.degraded === 'boolean' &&
      typeof availability.hasExpiredSources === 'boolean' &&
      isSourceList(availability.sources) &&
      Array.isArray(availability.episodes) &&
      availability.episodes.every(
        (episode: unknown) =>
          isEpisodeRef(episode) && optionalString(episode.title) && isSourceList(episode.sources),
      ))
  );
}
