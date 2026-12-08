import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Patch,
  Put,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { IsBoolean, IsString, Matches, MaxLength } from 'class-validator';
import type { AuthRequest, AuthenticatedUser } from '../auth/auth-request';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { SESSION_COOKIE_NAME } from '../auth/session-cookie';
import { hashToken, isToken } from '../auth/token';
import { PushNotificationsService } from './push-notifications.service';

class PushSettingsDto {
  @IsBoolean()
  enabled!: boolean;
}

class PushSubscriptionDto {
  @IsString()
  @MaxLength(2048)
  endpoint!: string;

  @Matches(/^[\w-]{22}$/)
  auth!: string;

  @Matches(/^B[\w-]{86}$/)
  p256dh!: string;
}

function sessionHash(request: AuthRequest) {
  const token = request.cookies?.[SESSION_COOKIE_NAME];
  if (!isToken(token)) throw new UnauthorizedException();
  return hashToken(token);
}

@Controller('push-notifications')
@UseGuards(SessionGuard, CsrfGuard)
export class PushNotificationsController {
  constructor(private readonly pushes: PushNotificationsService) {}

  @Get('settings')
  @Header('Cache-Control', 'private, no-store')
  settings(@CurrentUser() user: AuthenticatedUser, @Req() request: AuthRequest) {
    return this.pushes.settings(user.id, sessionHash(request));
  }

  @Patch('settings')
  updateSettings(@CurrentUser() user: AuthenticatedUser, @Body() { enabled }: PushSettingsDto) {
    return this.pushes.setEnabled(user.id, enabled);
  }

  @Put('subscription')
  @HttpCode(204)
  subscribe(@Req() request: AuthRequest, @Body() subscription: PushSubscriptionDto) {
    return this.pushes.subscribe(sessionHash(request), subscription);
  }
}
