import type { Response } from 'express';

export function responseBytes(response: Response): number {
  const header = response.getHeader('Content-Length');
  const parsed = typeof header === 'string' || typeof header === 'number' ? Number(header) : 0;

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}
