import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { getSessionCookieOptions, SESSION_COOKIE_NAME } from './session-cookie';
import { SessionGuard } from './guards/session.guard';
import { AuthUserDto } from './dto/auth-user.dto';
import { CsrfGuard } from './guards/csrf.guard';
import type { Response } from 'express';
import type { AuthRequest } from './auth-request';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { ResendVerificationDto } from './dto/resend-verification.dto';
import { RequestPasswordResetDto } from './dto/request-password-reset.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { AddEmailDto } from './dto/add-email.dto';
import { CurrentUser } from './decorators/current-user.decorator';
import type { AuthenticatedUser } from './auth-request';

@Controller('auth')
@UseGuards(CsrfGuard)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly sessionGuard: SessionGuard,
  ) {}

  @Post('register')
  @UseGuards(ThrottlerGuard)
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post('login')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) response: Response) {
    const { user, token, expiresAt } = await this.authService.login(dto);

    const isProduction = this.configService.getOrThrow<string>('NODE_ENV') === 'production';

    response.cookie(SESSION_COOKIE_NAME, token, {
      ...getSessionCookieOptions(isProduction),
      expires: expiresAt,
    });

    return { user };
  }

  @Get('me')
  async me(@Req() request: AuthRequest): Promise<{ user: AuthUserDto | null }> {
    const user = await this.sessionGuard.findUser(request.cookies?.[SESSION_COOKIE_NAME]);
    return {
      user: user
        ? {
            displayName: user.displayName,
            email: user.email,
            ...(user.accountKey ? { accountKey: user.accountKey } : {}),
            createdAt: user.createdAt,
            ...(user.role === 'admin' ? { canManagePlaybackAds: true } : {}),
          }
        : null,
    };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ success: true }> {
    await this.authService.logout(request.cookies?.[SESSION_COOKIE_NAME]);

    const isProduction = this.configService.getOrThrow<string>('NODE_ENV') === 'production';

    response.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions(isProduction));

    return { success: true };
  }

  @Post('verify-email')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.authService.verifyEmail(dto.token);
  }

  @Post('resend-verification')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  resendVerification(@Body() dto: ResendVerificationDto) {
    return this.authService.resendVerification(dto.email);
  }

  @Post('email/add')
  @HttpCode(200)
  @UseGuards(SessionGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  addEmail(@CurrentUser() user: AuthenticatedUser, @Body() dto: AddEmailDto) {
    return this.authService.addEmail(user.id, dto);
  }

  @Post('email/confirm')
  @HttpCode(200)
  @UseGuards(SessionGuard, ThrottlerGuard)
  confirmAddedEmail(@CurrentUser() user: AuthenticatedUser, @Body() dto: VerifyEmailDto) {
    return this.authService.confirmAddedEmail(user.id, dto.token);
  }

  @Post('request-password-reset')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  requestPasswordReset(@Body() dto: RequestPasswordResetDto) {
    return this.authService.requestPasswordReset(dto.email);
  }

  @Post('reset-password')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto.token, dto.password);
  }
}
