import { BadRequestException } from '@nestjs/common';

const cursorPattern =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)_([\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})$/i;

export function parseInboxCursor(value: string) {
  const match = cursorPattern.exec(value);
  if (!match) throw new BadRequestException('Invalid notification cursor');
  const [, timestamp, id] = match;
  const date = new Date(timestamp);
  if (
    timestamp.startsWith('0000-') ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 23) !== timestamp.slice(0, 23)
  ) {
    throw new BadRequestException('Invalid notification cursor');
  }
  return { timestamp, id };
}
