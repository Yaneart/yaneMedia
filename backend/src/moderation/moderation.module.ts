import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { NextFunction, Request, Response } from 'express';
import { AuthModule } from '../auth/auth.module';
import { AppConfigModule } from '../config/config.module';
import { DatabaseModule } from '../database/database.module';
import {
  StrictBodyFieldsGuard,
  StrictQueryFieldsGuard,
} from '../platform/http/strict-body-fields.guard';
import {
  AdminModerationController,
  AdminWorkspaceController,
  ModerationInboxController,
  ReportsController,
} from './moderation.controller';
import { ModerationRepository } from './moderation.repository';
import { ModerationService } from './moderation.service';
import { ModerationWorkspaceRepository } from './moderation-workspace.repository';
import { ReportCursorService } from './report-cursor.service';
import { StrictReportTargetGuard } from './strict-report-target.guard';
import {
  AdminProfileChangeRequestsController,
  ProfileChangeRequestsController,
} from './profile-change-requests.controller';
import { ProfileChangeRequestsRepository } from './profile-change-requests.repository';

@Module({
  imports: [
    AuthModule,
    AppConfigModule,
    DatabaseModule,
    ThrottlerModule.forRoot({ throttlers: [{ limit: 5, ttl: 60_000 }] }),
  ],
  controllers: [
    ReportsController,
    AdminModerationController,
    AdminWorkspaceController,
    ModerationInboxController,
    ProfileChangeRequestsController,
    AdminProfileChangeRequestsController,
  ],
  providers: [
    ModerationRepository,
    ModerationService,
    ModerationWorkspaceRepository,
    ProfileChangeRequestsRepository,
    ReportCursorService,
    StrictBodyFieldsGuard,
    StrictQueryFieldsGuard,
    StrictReportTargetGuard,
    ThrottlerGuard,
  ],
})
export class ModerationModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((_request: Request, response: Response, next: NextFunction) => {
        response.setHeader('Cache-Control', 'no-store');
        next();
      })
      .forRoutes(
        ReportsController,
        AdminModerationController,
        AdminWorkspaceController,
        ModerationInboxController,
        ProfileChangeRequestsController,
        AdminProfileChangeRequestsController,
      );
  }
}
