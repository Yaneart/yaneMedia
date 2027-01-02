import { ApiClientError, createApiUrl } from '@/shared/api';

import type { MediaAvailability, MediaSourceEpisodeRef } from '../model/mediaSource';
import { mapMediaAvailability } from './mapMediaAvailability';
import {
  isMediaAvailabilityProgressDto,
  type MediaAvailabilityProgressDto,
} from './mediaAvailabilityDto';

export type MediaAvailabilityProgress = {
  availability: MediaAvailability | null;
  state: 'pending' | 'complete';
};

export type StreamMediaAvailabilityOptions = MediaSourceEpisodeRef & {
  signal?: AbortSignal;
};

type ApiErrorEnvelope = {
  error?: {
    code?: string;
    message?: string;
  };
};

function createAvailabilityPath(
  mediaRef: string,
  { seasonNumber, episodeNumber, absoluteEpisodeNumber }: MediaSourceEpisodeRef,
) {
  const searchParams = new URLSearchParams();

  if (seasonNumber !== undefined) {
    searchParams.set('seasonNumber', String(seasonNumber));
  }

  if (episodeNumber !== undefined) {
    searchParams.set('episodeNumber', String(episodeNumber));
  }

  if (absoluteEpisodeNumber !== undefined) {
    searchParams.set('absoluteEpisodeNumber', String(absoluteEpisodeNumber));
  }

  const query = searchParams.toString();

  return `/media/${encodeURIComponent(mediaRef)}/availability/stream${query ? `?${query}` : ''}`;
}

async function createResponseError(response: Response) {
  const payload = (await response.json().catch(() => null)) as ApiErrorEnvelope | null;

  return new ApiClientError(
    payload?.error?.message ?? 'Request failed',
    response.status,
    payload?.error?.code ?? 'HTTP_ERROR',
  );
}

function parseProgressEvent(value: string): MediaAvailabilityProgressDto | null {
  let event = '';
  const lines: string[] = [];
  for (const line of value.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).replace(/^ /, '');
    if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
    if (line === 'data') lines.push('');
  }

  const data = lines.join('\n');
  if (event === 'error') {
    throw new Error(data || 'Availability stream returned an error.');
  }
  if (!lines.length) {
    return null;
  }

  let snapshot: unknown;
  try {
    snapshot = JSON.parse(data);
  } catch (cause) {
    throw new Error('Availability stream returned an invalid JSON payload.', { cause });
  }
  if (!isMediaAvailabilityProgressDto(snapshot)) {
    throw new Error('Availability stream returned an invalid snapshot.');
  }

  return snapshot;
}

export async function streamMediaAvailability(
  mediaRef: string,
  options: StreamMediaAvailabilityOptions,
  onProgress: (snapshot: MediaAvailabilityProgress) => void,
): Promise<void> {
  const response = await fetch(createApiUrl(createAvailabilityPath(mediaRef, options)), {
    cache: 'no-store',
    headers: {
      Accept: 'text/event-stream',
    },
    signal: options.signal,
  });

  if (!response.ok) {
    throw await createResponseError(response);
  }

  if (!response.body) {
    throw new Error('Availability stream is not readable.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedCompleteSnapshot = false;

  const emitBufferedEvents = () => {
    buffer = buffer.replaceAll('\r\n', '\n');
    let boundary = buffer.indexOf('\n\n');

    while (boundary !== -1) {
      const event = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const snapshot = parseProgressEvent(event);

      if (snapshot) {
        receivedCompleteSnapshot ||= snapshot.state === 'complete';
        onProgress({
          availability:
            snapshot.availability === null ? null : mapMediaAvailability(snapshot.availability),
          state: snapshot.state,
        });
        options.signal?.throwIfAborted();
      }

      boundary = buffer.indexOf('\n\n');
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      options.signal?.throwIfAborted();
      buffer += decoder.decode(value, { stream: !done });
      emitBufferedEvents();

      if (done) {
        break;
      }
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }

  if (!receivedCompleteSnapshot) {
    throw new Error('Availability stream ended before completion.');
  }
}
