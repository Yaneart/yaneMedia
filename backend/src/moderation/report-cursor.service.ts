import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CURSOR_TTL_MS, SignedCursor } from '../platform/http/signed-cursor';
import type { AdminReportStatus } from './dto/moderation.dto';

export interface ReportBoundary {
  createdAt: Date;
  reportId: string;
}

interface CursorPayload {
  version: 1;
  status: AdminReportStatus;
  createdAt: string;
  reportId: string;
  expiresAt: number;
}

@Injectable()
export class ReportCursorService {
  private readonly cursor: SignedCursor;

  constructor(config: ConfigService) {
    this.cursor = new SignedCursor(config, 'admin-reports:');
  }

  encode(status: AdminReportStatus, boundary: ReportBoundary): string {
    const payload: CursorPayload = {
      version: 1,
      status,
      createdAt: boundary.createdAt.toISOString(),
      reportId: boundary.reportId,
      expiresAt: Date.now() + CURSOR_TTL_MS,
    };
    return this.cursor.encode(payload);
  }

  decode(cursor: string, status: AdminReportStatus): ReportBoundary {
    const payload = this.cursor.decode(cursor, (value): value is CursorPayload =>
      isCursorPayload(value, status),
    );
    return { createdAt: new Date(payload.createdAt), reportId: payload.reportId };
  }
}

function isCursorPayload(value: unknown, status: AdminReportStatus): value is CursorPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const payload = value as Record<string, unknown>;
  const createdAt = typeof payload.createdAt === 'string' ? new Date(payload.createdAt) : undefined;
  return (
    payload.version === 1 &&
    payload.status === status &&
    createdAt !== undefined &&
    !Number.isNaN(createdAt.getTime()) &&
    typeof payload.reportId === 'string' &&
    REPORT_ID_PATTERN.test(payload.reportId)
  );
}

const REPORT_ID_PATTERN =
  /^report_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
