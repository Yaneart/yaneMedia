import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Put,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth-request';
import { OptionalCurrentUser } from '../auth/decorators/current-user.decorator';
import { AdminGuard } from '../auth/guards/admin.guard';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { OptionalSessionGuard } from '../auth/guards/optional-session.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { NoStore } from '../platform/http/cache-policy';
import { StrictBodyFields, StrictBodyFieldsGuard } from '../platform/http/strict-body-fields.guard';
import { PLAYBACK_AD_VIDEO_MAX_BYTES, PlaybackAdVideoStore } from './playback-ad-video.store';
import {
  type ActivePlaybackAdsDto,
  PlaybackAdEventDto,
  PlaybackAdSettingsDto,
  PlaybackAdStatisticsParamsDto,
} from './playback-ads.dto';
import { PlaybackAdsService } from './playback-ads.service';

@Controller()
export class PlaybackAdsController {
  constructor(
    private readonly ads: PlaybackAdsService,
    private readonly videos: PlaybackAdVideoStore,
  ) {}

  @Get('playback/ads/videos/:key/:name')
  async getVideo(@Param('key') key: string, @Res() response: Response): Promise<void> {
    response.set('Cache-Control', 'no-store');
    const path = await this.videos.find(key);
    if (!path) throw new NotFoundException();

    await new Promise<void>((resolve, reject) => {
      response.sendFile(
        path,
        {
          cacheControl: false,
          headers: {
            'Content-Type': 'video/mp4',
            'Cache-Control': 'public, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
          },
        },
        (error) => {
          if (!error || response.destroyed || response.headersSent) {
            if (error && !response.destroyed) response.destroy();
            resolve();
          } else {
            const status = (error as { status?: number }).status ?? 500;
            response.set('Cache-Control', 'no-store').type('json');
            response.removeHeader('Last-Modified');
            response.removeHeader('Content-Length');
            if (status !== 416) response.removeHeader('Content-Range');
            const message = 'Не удалось открыть видеоролик.';
            const code =
              status === 416
                ? 'RANGE_NOT_SATISFIABLE'
                : status === 412
                  ? 'PRECONDITION_FAILED'
                  : undefined;
            reject(new HttpException(code ? { code, message } : message, status));
          }
        },
      );
    });
  }

  @Post('admin/playback-ads/videos')
  @NoStore()
  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  @UseGuards(SessionGuard, AdminGuard, CsrfGuard, ThrottlerGuard)
  @UseInterceptors(
    FileInterceptor('video', {
      limits: { fileSize: PLAYBACK_AD_VIDEO_MAX_BYTES + 1, files: 1, fields: 1, fieldSize: 2048 },
    }),
  )
  async uploadVideo(
    @UploadedFile() file: { buffer: Buffer } | undefined,
    @Body('name') name: unknown,
  ) {
    return { videoUrl: await this.videos.save(file?.buffer ?? Buffer.alloc(0), name) };
  }

  @Get('playback/ads')
  @NoStore()
  @UseGuards(OptionalSessionGuard)
  async getActiveConfig(
    @OptionalCurrentUser() user?: AuthenticatedUser,
  ): Promise<ActivePlaybackAdsDto | null> {
    return user?.isSponsor ? null : this.ads.getActiveConfig();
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

  @Delete('admin/playback-ads/statistics/:clipId/:placement')
  @HttpCode(204)
  @NoStore()
  @UseGuards(SessionGuard, AdminGuard, CsrfGuard)
  deleteStatistics(@Param() target: PlaybackAdStatisticsParamsDto): Promise<void> {
    return this.ads.deleteStatistics(target);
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
    'clickUrls',
    'prerollEnabled',
    'midrollEnabled',
    'skipAfterSeconds',
    'midrollIntervalMinutes',
  )
  saveSettings(@Body() input: PlaybackAdSettingsDto): Promise<PlaybackAdSettingsDto> {
    return this.ads.saveSettings(input);
  }
}
