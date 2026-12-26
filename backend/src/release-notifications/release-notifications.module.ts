import { FriendsModule } from '../friends/friends.module';
import { MediaCommentsModule } from '../media-comments/media-comments.module';
import { TelegramBotModule } from '../telegram-bot/telegram-bot.module';
import { NotificationDelivery } from './notification-delivery';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AppConfigModule } from '../config/config.module';
import { DatabaseModule } from '../database/database.module';
import { MediaModule } from '../media/media.module';
import { PushNotificationsController } from './push-notifications.controller';
import { PushNotificationsService } from './push-notifications.service';
import { ReleaseNotificationsController } from './release-notifications.controller';
import { ReleaseNotificationsScheduler } from './release-notifications.scheduler';
import { ReleaseNotificationsService } from './release-notifications.service';

@Module({
  imports: [
    AppConfigModule,
    AuthModule,
    DatabaseModule,
    MediaModule,
    FriendsModule,
    MediaCommentsModule,
    TelegramBotModule,
  ],
  controllers: [ReleaseNotificationsController, PushNotificationsController],
  providers: [
    NotificationDelivery,
    ReleaseNotificationsService,
    ReleaseNotificationsScheduler,
    PushNotificationsService,
  ],
})
export class ReleaseNotificationsModule {}
