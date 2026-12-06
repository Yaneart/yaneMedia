import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const CURSOR_TTL_MS = 60 * 60_000;

export function throwCursorInvalid(): never {
  throw new BadRequestException({
    code: 'CURSOR_INVALID',
    message: 'Курсор недействителен или истёк',
  });
}

export class SignedCursor {
  private readonly secret: Buffer;

  constructor(
    config: ConfigService,
    private readonly signaturePrefix = '',
  ) {
    this.secret = Buffer.from(
      config.get<string>('CURSOR_SECRET') ?? randomBytes(32).toString('hex'),
    );
  }

  digest(value: string): string {
    return createHmac('sha256', this.secret).update(value).digest('base64url');
  }

  encode<Payload extends { expiresAt: number }>(payload: Payload): string {
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${encoded}.${this.digest(this.signaturePrefix + encoded)}`;
  }

  decode<Payload extends { expiresAt: number }>(
    cursor: string,
    validate: (value: unknown) => value is Payload,
  ): Payload {
    const [encoded, signature, ...extra] = cursor.split('.');
    if (!encoded || !signature || extra.length) return throwCursorInvalid();

    const expected = Buffer.from(this.digest(this.signaturePrefix + encoded));
    const received = Buffer.from(signature);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
      return throwCursorInvalid();
    }

    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    } catch {
      return throwCursorInvalid();
    }
    if (
      !validate(payload) ||
      !Number.isSafeInteger(payload.expiresAt) ||
      payload.expiresAt <= Date.now()
    ) {
      return throwCursorInvalid();
    }
    return payload;
  }
}
