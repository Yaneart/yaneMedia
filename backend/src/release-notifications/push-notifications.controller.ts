import {
  Body,
  ConflictException,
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

class PushSessionDto {
  @Matches(/^[a-f0-9]{64}$/)
  sessionKey!: string;
}

class PushSettingsDto extends PushSessionDto {
  @IsBoolean()
  enabled!: boolean;
}

class PushSubscriptionDto extends PushSessionDto {
  @IsString()
  @MaxLength(2048)
  endpoint!: string;

  @Matches(/^[\w-]{22}$/)
  auth!: string;

  @Matches(/^B[\w-]{86}$/)
  p256dh!: string;
}

function pushSession(request: AuthRequest) {
  const token = request.cookies?.[SESSION_COOKIE_NAME];
  if (!isToken(token)) throw new UnauthorizedException();
  return { hash: hashToken(token), key: hashToken(`push:${token}`) };
}

function requirePushSession(request: AuthRequest, expected: string) {
  const session = pushSession(request);
  if (session.key !== expected) throw new ConflictException();
  return session.hash;
}

@Controller('push-notifications')
@UseGuards(SessionGuard, CsrfGuard)
export class PushNotificationsController {
  constructor(private readonly pushes: PushNotificationsService) {}

  @Get('settings')
  @Header('Cache-Control', 'private, no-store')
  async settings(@CurrentUser() user: AuthenticatedUser, @Req() request: AuthRequest) {
    const session = pushSession(request);
    return {
      ...(await this.pushes.settings(user.id, session.hash)),
      accountKey: user.accountKey ?? user.email,
      sessionKey: session.key,
    };
  }

  @Patch('settings')
  updateSettings(@Req() request: AuthRequest, @Body() { enabled, sessionKey }: PushSettingsDto) {
    return this.pushes.setEnabled(requirePushSession(request, sessionKey), enabled);
  }

  @Put('subscription')
  @HttpCode(204)
  subscribe(@Req() request: AuthRequest, @Body() subscription: PushSubscriptionDto) {
    return this.pushes.subscribe(
      requirePushSession(request, subscription.sessionKey),
      subscription,
    );
  }
}
