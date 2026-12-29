import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/config.module';
import { AppLogger } from './platform/logging/app-logger';
import { ApiExceptionFilter } from './platform/http/api-error/api-exception/api-exception.filter';
import { MediaModule } from './media/media.module';
import { DatabaseModule } from './database/database.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { FavoritesModule } from './favorites/favorites.module';
import { FriendsModule } from './friends/friends.module';
import { ReleaseNotificationsModule } from './release-notifications/release-notifications.module';
import { HistoryModule } from './history/history.module';
import { ContinueWatchingModule } from './continue-watching/continue-watching.module';
import { ProfileModule } from './profile/profile.module';
import { RatingsModule } from './ratings/ratings.module';
import { ReviewsModule } from './reviews/reviews.module';
import { ReviewCommentsModule } from './comments/review-comments.module';
import { ModerationModule } from './moderation/moderation.module';
import { MediaCommentsModule } from './media-comments/media-comments.module';
import { PlaybackAdsModule } from './playback-ads/playback-ads.module';
import { TelegramBotModule } from './telegram-bot/telegram-bot.module';
import { RoomsModule } from './rooms/rooms.module';
import { HealthModule } from './health/health.module';
import { TorrentDiscoveryModule } from './torrent/torrent-discovery.module';

@Module({
  imports: [
    AppConfigModule,
    MediaModule,
    DatabaseModule,
    UsersModule,
    AuthModule,
    FavoritesModule,
    FriendsModule,
    ReleaseNotificationsModule,
    TelegramBotModule,
    HistoryModule,
    ContinueWatchingModule,
    RatingsModule,
    ReviewsModule,
    ReviewCommentsModule,
    MediaCommentsModule,
    ModerationModule,
    ProfileModule,
    PlaybackAdsModule,
    HealthModule,
    TorrentDiscoveryModule,
    RoomsModule,
  ],
  providers: [AppLogger, ApiExceptionFilter],
  exports: [AppLogger, ApiExceptionFilter],
})
export class AppModule {}
