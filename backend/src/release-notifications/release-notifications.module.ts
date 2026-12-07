import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AppConfigModule } from '../config/config.module';
import { DatabaseModule } from '../database/database.module';
import { MediaModule } from '../media/media.module';
import { ReleaseNotificationsController } from './release-notifications.controller';
import { ReleaseNotificationsScheduler } from './release-notifications.scheduler';
import { ReleaseNotificationsService } from './release-notifications.service';

@Module({
  imports: [AppConfigModule, AuthModule, DatabaseModule, MediaModule],
  controllers: [ReleaseNotificationsController],
  providers: [ReleaseNotificationsService, ReleaseNotificationsScheduler],
})
export class ReleaseNotificationsModule {}
