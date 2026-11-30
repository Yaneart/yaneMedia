import { Body, Controller, Get, HttpCode, Post, Put, UseGuards } from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { AdminGuard } from '../auth/guards/admin.guard';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { NoStore } from '../platform/http/cache-policy';
import { StrictBodyFields, StrictBodyFieldsGuard } from '../profile/strict-body-fields.guard';
import {
  type ActivePlaybackAdsDto,
  PlaybackAdEventDto,
  PlaybackAdSettingsDto,
} from './playback-ads.dto';
import { PlaybackAdsService } from './playback-ads.service';

@Controller()
export class PlaybackAdsController {
  constructor(private readonly ads: PlaybackAdsService) {}

  @Get('playback/ads')
  @NoStore()
  getActiveConfig(): Promise<ActivePlaybackAdsDto | null> {
    return this.ads.getActiveConfig();
  }

  @Post('playback/ads/events')
  @HttpCode(204)
  @NoStore()
  @Throttle({ default: { limit: 180, ttl: 60_000 } })
  @UseGuards(CsrfGuard, ThrottlerGuard, StrictBodyFieldsGuard)
  @StrictBodyFields('impressionId', 'clipId', 'placement', 'event')
  recordEvent(@Body() input: PlaybackAdEventDto): Promise<void> {
    return this.ads.recordEvent(input);
  }

  @Get('admin/playback-ads/statistics')
  @NoStore()
  @UseGuards(SessionGuard, AdminGuard)
  getStatistics() {
    return this.ads.getStatistics();
  }

  @Get('admin/playback-ads')
  @NoStore()
  @UseGuards(SessionGuard, AdminGuard)
  getSettings(): Promise<PlaybackAdSettingsDto> {
    return this.ads.getSettings();
  }

  @Put('admin/playback-ads')
  @NoStore()
  @UseGuards(SessionGuard, AdminGuard, CsrfGuard, StrictBodyFieldsGuard)
  @StrictBodyFields(
    'enabled',
    'videoUrls',
    'prerollEnabled',
    'midrollEnabled',
    'skipAfterSeconds',
    'midrollIntervalMinutes',
  )
  saveSettings(@Body() input: PlaybackAdSettingsDto): Promise<PlaybackAdSettingsDto> {
    return this.ads.saveSettings(input);
  }
}
