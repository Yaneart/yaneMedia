import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CURSOR_TTL_MS, SignedCursor } from '../platform/http/signed-cursor';

export type PublicProfileCollection = 'favorites' | 'ratings';

export interface ProfileCollectionBoundary {
  addedAt: string;
  mediaRef: string;
}

interface CursorPayload extends ProfileCollectionBoundary {
  version: 1 | 2;
  collection: PublicProfileCollection;
  handle: string;
  owner?: string;
  expiresAt: number;
}

@Injectable()
export class ProfileCollectionCursorService {
  private readonly cursor: SignedCursor;

  constructor(config: ConfigService) {
    this.cursor = new SignedCursor(config);
  }

  encode(
    collection: PublicProfileCollection,
    handle: string,
    boundary: ProfileCollectionBoundary,
    userId?: string,
  ): string {
    const payload: CursorPayload = {
      version: 2,
      collection,
      handle,
      ...(userId ? { owner: this.cursor.digest(`profile:${handle}:${userId}`) } : {}),
      addedAt: boundary.addedAt,
      mediaRef: boundary.mediaRef,
      expiresAt: Date.now() + CURSOR_TTL_MS,
    };
    return this.cursor.encode(payload);
  }

  decode(
    cursor: string,
    collection: PublicProfileCollection,
    handle: string,
    userId?: string,
  ): ProfileCollectionBoundary {
    const payload = this.cursor.decode(
      cursor,
      (value): value is CursorPayload =>
        isCursorPayload(value, collection, handle) &&
        // Pre-migration v1/v2 cursors only carried the handle and expire within one hour.
        (value.owner === undefined ||
          (!!userId && value.owner === this.cursor.digest(`profile:${handle}:${userId}`))),
    );
    return { addedAt: payload.addedAt, mediaRef: payload.mediaRef };
  }
}

function isCursorPayload(
  value: unknown,
  collection: PublicProfileCollection,
  handle: string,
): value is CursorPayload {
  if (!isRecord(value)) return false;

  return (
    (value.version === 1 || value.version === 2) &&
    value.collection === collection &&
    value.handle === handle &&
    typeof value.addedAt === 'string' &&
    (value.version === 1 ? /\.\d{3}Z$/ : /\.\d{6}Z$/).test(value.addedAt) &&
    Number.isFinite(Date.parse(value.addedAt)) &&
    typeof value.mediaRef === 'string' &&
    /^work_[0-9a-f-]{36}$/.test(value.mediaRef)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
