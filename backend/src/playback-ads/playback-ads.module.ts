import { Module } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthModule } from '../auth/auth.module';
import { AppConfigModule } from '../config/config.module';
import { DatabaseModule } from '../database/database.module';
import { StrictBodyFieldsGuard } from '../platform/http/strict-body-fields.guard';
import { PlaybackAdVideoStore } from './playback-ad-video.store';
import { PlaybackAdsController } from './playback-ads.controller';
import { PlaybackAdsService } from './playback-ads.service';

@Module({
  imports: [AuthModule, AppConfigModule, DatabaseModule],
  controllers: [PlaybackAdsController],
  providers: [PlaybackAdsService, PlaybackAdVideoStore, StrictBodyFieldsGuard, ThrottlerGuard],
})
export class PlaybackAdsModule {}
