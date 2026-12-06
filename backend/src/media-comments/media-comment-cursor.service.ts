import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CURSOR_TTL_MS, SignedCursor } from '../platform/http/signed-cursor';
const COMMENT_ID_PATTERN =
  /^media_comment_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface MediaCommentBoundary {
  createdAt: Date;
  commentId: string;
}

interface CursorPayload {
  version: 1;
  mediaKey: string;
  after: SerializedBoundary;
  expiresAt: number;
}

interface SerializedBoundary {
  createdAt: string;
  commentId: string;
}

@Injectable()
export class MediaCommentCursorService {
  private readonly cursor: SignedCursor;

  constructor(config: ConfigService) {
    this.cursor = new SignedCursor(config);
  }

  encode(mediaRef: string, after: MediaCommentBoundary): string {
    const payload: CursorPayload = {
      version: 1,
      mediaKey: this.mediaKey(mediaRef),
      after: serialize(after),
      expiresAt: Date.now() + CURSOR_TTL_MS,
    };
    return this.cursor.encode(payload);
  }

  decode(cursor: string, mediaRef: string): MediaCommentBoundary {
    const payload = this.cursor.decode(cursor, (value): value is CursorPayload =>
      isCursorPayload(value, this.mediaKey(mediaRef)),
    );
    return deserialize(payload.after);
  }

  private mediaKey(mediaRef: string): string {
    return this.cursor.digest('media-comments:' + mediaRef);
  }
}

function serialize(boundary: MediaCommentBoundary): SerializedBoundary {
  return { createdAt: boundary.createdAt.toISOString(), commentId: boundary.commentId };
}

function deserialize(boundary: SerializedBoundary): MediaCommentBoundary {
  return { createdAt: new Date(boundary.createdAt), commentId: boundary.commentId };
}

function isCursorPayload(value: unknown, mediaKey: string): value is CursorPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  return payload.version === 1 && payload.mediaKey === mediaKey && isBoundary(payload.after);
}

function isBoundary(value: unknown): value is SerializedBoundary {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const boundary = value as Record<string, unknown>;
  const createdAt =
    typeof boundary.createdAt === 'string' ? new Date(boundary.createdAt) : undefined;
  return (
    createdAt !== undefined &&
    !Number.isNaN(createdAt.getTime()) &&
    typeof boundary.commentId === 'string' &&
    COMMENT_ID_PATTERN.test(boundary.commentId)
  );
}
