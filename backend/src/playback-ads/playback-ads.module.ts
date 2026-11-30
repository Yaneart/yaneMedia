import { Module } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthModule } from '../auth/auth.module';
import { AppConfigModule } from '../config/config.module';
import { DatabaseModule } from '../database/database.module';
import { StrictBodyFieldsGuard } from '../profile/strict-body-fields.guard';
import { PlaybackAdsController } from './playback-ads.controller';
import { PlaybackAdsService } from './playback-ads.service';

@Module({
  imports: [AuthModule, AppConfigModule, DatabaseModule],
  controllers: [PlaybackAdsController],
  providers: [PlaybackAdsService, StrictBodyFieldsGuard, ThrottlerGuard],
})
export class PlaybackAdsModule {}
