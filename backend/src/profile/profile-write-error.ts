import { ConflictException } from '@nestjs/common';
import { DrizzleQueryError } from 'drizzle-orm';
import { DatabaseError } from 'pg';

export function rethrowProfileWriteError(error: unknown): never {
  const cause = error instanceof DrizzleQueryError ? error.cause : error;
  if (
    cause instanceof DatabaseError &&
    cause.code === '23505' &&
    cause.constraint === 'users_handle_unique'
  ) {
    throw new ConflictException({
      code: 'HANDLE_TAKEN',
      message: 'Этот handle уже занят',
      details: {
        fields: [{ path: 'handle', code: 'HANDLE_TAKEN', message: 'Этот handle уже занят' }],
      },
    });
  }
  throw error;
}
