import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../auth/guards/admin.guard';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { NoStore } from '../platform/http/cache-policy';
import { StrictBodyFields, StrictBodyFieldsGuard } from '../profile/strict-body-fields.guard';
import { type ActivePlaybackAdsDto, PlaybackAdSettingsDto } from './playback-ads.dto';
import { PlaybackAdsService } from './playback-ads.service';

@Controller()
export class PlaybackAdsController {
  constructor(private readonly ads: PlaybackAdsService) {}

  @Get('playback/ads')
  @NoStore()
  getActiveConfig(): Promise<ActivePlaybackAdsDto | null> {
    return this.ads.getActiveConfig();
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
