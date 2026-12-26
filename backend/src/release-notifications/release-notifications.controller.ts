import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { IsIn, IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import type { AuthenticatedUser } from '../auth/auth-request';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { ReleaseNotificationsService } from './release-notifications.service';

class ReleaseNotificationSettingsDto {
  @IsBoolean()
  enabled!: boolean;
}

const channels = ['request', 'accept', 'reply', 'invite', 'join', 'release'].flatMap((kind) =>
  ['site', 'push', 'telegram'].map((channel) => kind + '.' + channel),
);
class ChannelDto {
  @IsIn(channels)
  channel!: string;
  @IsBoolean()
  enabled!: boolean;
}

class InboxQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  before?: string;
}

@Controller('release-notifications')
@UseGuards(SessionGuard, CsrfGuard)
export class ReleaseNotificationsController {
  constructor(private readonly notifications: ReleaseNotificationsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: InboxQueryDto) {
    return this.notifications.list(user.id, query.before);
  }

  @Get('settings')
  @Header('Cache-Control', 'private, no-store')
  settings(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.getSetting(user.id);
  }

  @Patch('settings')
  updateSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body() settings: ReleaseNotificationSettingsDto,
  ) {
    return this.notifications.setSetting(user.id, settings.enabled);
  }

  @Patch('channels')
  changeChannel(@CurrentUser() user: AuthenticatedUser, @Body() body: ChannelDto) {
    return this.notifications.setChannel(user.id, body.channel, body.enabled);
  }

  @Post('read')
  @HttpCode(204)
  async readAll(@CurrentUser() user: AuthenticatedUser) {
    await this.notifications.markRead(user.id);
  }

  @Post(':id/read')
  @HttpCode(204)
  async read(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    await this.notifications.markRead(user.id, id);
  }

  @Post('clear')
  @HttpCode(200)
  clear(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.clear(user.id);
  }

  @Post('clear/:token/undo')
  @HttpCode(204)
  async undoClear(
    @CurrentUser() user: AuthenticatedUser,
    @Param('token', new ParseUUIDPipe({ version: '4' })) token: string,
  ) {
    await this.notifications.undoClear(user.id, token);
  }
}
