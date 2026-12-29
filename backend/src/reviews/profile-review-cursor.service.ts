import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CURSOR_TTL_MS, SignedCursor } from '../platform/http/signed-cursor';

export interface ProfileReviewBoundary {
  createdAt: Date;
  reviewId: string;
}

type Scope = 'public' | 'own';

interface CursorPayload {
  version: 1;
  ownerKey: string;
  createdAt: string;
  reviewId: string;
  expiresAt: number;
}

@Injectable()
export class ProfileReviewCursorService {
  private readonly cursor: SignedCursor;

  constructor(config: ConfigService) {
    this.cursor = new SignedCursor(config);
  }

  encode(ownerId: string, boundary: ProfileReviewBoundary, scope: Scope): string {
    const payload: CursorPayload = {
      version: 1,
      ownerKey: this.ownerKey(ownerId, scope),
      createdAt: boundary.createdAt.toISOString(),
      reviewId: boundary.reviewId,
      expiresAt: Date.now() + CURSOR_TTL_MS,
    };
    return this.cursor.encode(payload);
  }

  decode(cursor: string, ownerId: string, scope: Scope): ProfileReviewBoundary {
    const payload = this.cursor.decode(cursor, (value): value is CursorPayload =>
      isCursorPayload(value, this.ownerKey(ownerId, scope)),
    );
    return { createdAt: new Date(payload.createdAt), reviewId: payload.reviewId };
  }

  private ownerKey(ownerId: string, scope: Scope): string {
    return this.cursor.digest(`review-profile:${scope}:${ownerId}`);
  }
}

function isCursorPayload(value: unknown, ownerKey: string): value is CursorPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  const createdAt = typeof payload.createdAt === 'string' ? new Date(payload.createdAt) : undefined;

  return (
    payload.version === 1 &&
    payload.ownerKey === ownerKey &&
    createdAt !== undefined &&
    !Number.isNaN(createdAt.getTime()) &&
    typeof payload.reviewId === 'string' &&
    /^review_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      payload.reviewId,
    )
  );
}
