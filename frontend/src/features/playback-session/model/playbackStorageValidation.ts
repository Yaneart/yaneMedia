export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isOptionalPositiveNumber(value: unknown): value is number | undefined {
  return value === undefined || isPositiveFiniteNumber(value);
}

function isOptionalNonNegativeInteger(value: unknown): value is number | undefined {
  return value === undefined || isNonNegativeInteger(value);
}

function isArtworkSnapshot(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }

  if (!isRecord(value)) {
    return false;
  }

  return (
    isNonEmptyString(value.url) &&
    isOptionalPositiveNumber(value.width) &&
    isOptionalPositiveNumber(value.height) &&
    (value.accentColor === undefined || typeof value.accentColor === 'string')
  );
}

export function isMediaSnapshot(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value.title) &&
    (value.slug === undefined || isNonEmptyString(value.slug)) &&
    isArtworkSnapshot(value.artwork)
  );
}

export function isEpisodeSelection(value: unknown): boolean {
  if (value === null) {
    return true;
  }

  if (!isRecord(value)) {
    return false;
  }

  return (
    isNonNegativeInteger(value.episodeNumber) &&
    isOptionalNonNegativeInteger(value.seasonNumber) &&
    isOptionalNonNegativeInteger(value.absoluteEpisodeNumber)
  );
}
