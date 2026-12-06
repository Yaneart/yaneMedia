import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CURSOR_TTL_MS, SignedCursor } from '../platform/http/signed-cursor';
import type { ReviewSort } from './dto/review.dto';

export const REVIEW_LIST_SNAPSHOT_TTL_MS = CURSOR_TTL_MS;

export interface ReviewListCursor {
  snapshotId: string;
  position: number;
}

interface CursorPayload extends ReviewListCursor {
  version: 1;
  mediaRef: string;
  sort: ReviewSort;
  expiresAt: number;
}

@Injectable()
export class ReviewListCursorService {
  private readonly cursor: SignedCursor;

  constructor(config: ConfigService) {
    this.cursor = new SignedCursor(config);
  }

  encode(mediaRef: string, sort: ReviewSort, cursor: ReviewListCursor, expiresAt: Date): string {
    const payload: CursorPayload = {
      version: 1,
      mediaRef,
      sort,
      snapshotId: cursor.snapshotId,
      position: cursor.position,
      expiresAt: expiresAt.getTime(),
    };
    return this.cursor.encode(payload);
  }

  decode(cursor: string, mediaRef: string, sort: ReviewSort): ReviewListCursor {
    const payload = this.cursor.decode(cursor, (value): value is CursorPayload =>
      isCursorPayload(value, mediaRef, sort),
    );
    return { snapshotId: payload.snapshotId, position: payload.position };
  }
}

function isCursorPayload(
  value: unknown,
  mediaRef: string,
  sort: ReviewSort,
): value is CursorPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  return (
    payload.version === 1 &&
    payload.mediaRef === mediaRef &&
    payload.sort === sort &&
    typeof payload.snapshotId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      payload.snapshotId,
    ) &&
    typeof payload.position === 'number' &&
    Number.isSafeInteger(payload.position) &&
    payload.position >= 0
  );
}
