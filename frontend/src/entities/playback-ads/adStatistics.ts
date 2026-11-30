import type { PlayerAdEvent } from '@yaneart/yaneplayer';
import { apiRequest } from '@/shared/api';
import type { PlaybackAdPlacement } from './index';

export const playerAdEvents = ['yp-adstart', 'yp-adskip', 'yp-adcomplete', 'yp-aderror'] as const;

const eventNames = {
  adstart: 'start',
  adskip: 'skip',
  adcomplete: 'complete',
  aderror: 'error',
} as const;

function newImpressionId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // randomUUID is unavailable on plain HTTP installations.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createAdStatistics(placement: PlaybackAdPlacement, clipIds?: readonly string[]) {
  if (!clipIds?.length) return null;
  const impressions = new Map<number, string>();

  return ({ type, index, count }: PlayerAdEvent) => {
    const clipId = clipIds[index];
    if (count !== clipIds.length || !clipId) return;
    const impressionId = impressions.get(index) ?? newImpressionId();
    impressions.set(index, impressionId);
    void apiRequest('/playback/ads/events', {
      method: 'POST',
      credentials: 'omit',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
      body: JSON.stringify({ impressionId, clipId, placement, event: eventNames[type] }),
    }).catch(() => undefined);
  };
}
