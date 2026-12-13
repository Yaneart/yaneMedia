import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Logger,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ThrottlerGuard } from '@nestjs/throttler';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { Response } from 'express';
import { AuthRepository } from './auth.repository';
import type { AuthRequest } from './auth-request';
import { AuthService } from './auth.service';
import { CsrfGuard } from './guards/csrf.guard';
import { SessionGuard } from './guards/session.guard';
import { getSessionCookieOptions, SESSION_COOKIE_NAME } from './session-cookie';
import { TelegramLoginService } from './telegram-login.service';
import { generateToken, hashToken, isToken } from './token';

const FLOW_TTL = 10 * 60_000;
const SOCIAL_INTENTS = ['rating', 'review', 'comment', 'report', 'profile', 'torrent'] as const;

class TelegramStartDto {
  @IsIn(['login', 'link'])
  mode!: 'login' | 'link';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  returnTo?: string;

  @IsOptional()
  @IsIn(SOCIAL_INTENTS)
  intent?: (typeof SOCIAL_INTENTS)[number];
}

type TelegramFlow = {
  mode: TelegramStartDto['mode'];
  returnTo?: string;
  intent?: TelegramStartDto['intent'];
  state: string;
  verifier: string;
  sessionHash: string | null;
  expiresAt: number;
};

function readFlow(value: unknown): TelegramFlow | null {
  if (!value || typeof value !== 'object') return null;
  const flow = value as Partial<TelegramFlow>;
  if (
    (flow.mode !== 'link' && flow.mode !== 'login') ||
    !isToken(flow.state) ||
    !isToken(flow.verifier) ||
    (flow.sessionHash !== null && typeof flow.sessionHash !== 'string') ||
    typeof flow.expiresAt !== 'number' ||
    flow.expiresAt <= Date.now()
  )
    return null;
  return flow as TelegramFlow;
}

@Controller('auth/telegram')
@UseGuards(CsrfGuard)
export class TelegramLoginController {
  private readonly logger = new Logger(TelegramLoginController.name);

  constructor(
    private readonly telegram: TelegramLoginService,
    private readonly auth: AuthService,
    private readonly repository: AuthRepository,
    private readonly sessions: SessionGuard,
    private readonly config: ConfigService,
  ) {}

  private get production() {
    return this.config.get<string>('NODE_ENV') === 'production';
  }

  private get cookieName() {
    return this.production ? '__Host-yanemedia_telegram' : 'yanemedia_telegram';
  }

  private get origin() {
    return this.config.getOrThrow<string>('FRONTEND_ORIGIN');
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  status() {
    return { enabled: this.telegram.enabled };
  }

  @Post('start')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(ThrottlerGuard)
  async start(
    @Body() dto: TelegramStartDto,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const session = request.cookies?.[SESSION_COOKIE_NAME];
    if (dto.mode === 'link' && !(await this.sessions.findUser(session))) {
      throw new UnauthorizedException('Войдите в аккаунт yaneMedia.');
    }
    const flow: TelegramFlow = {
      mode: dto.mode,
      returnTo: dto.returnTo,
      intent: dto.intent,
      state: generateToken(),
      verifier: generateToken(),
      sessionHash: isToken(session) ? hashToken(session) : null,
      expiresAt: Date.now() + FLOW_TTL,
    };
    const url = this.telegram.authorizationUrl(flow.state, flow.verifier);
    response.cookie(this.cookieName, flow, {
      ...getSessionCookieOptions(this.production),
      maxAge: FLOW_TTL,
    });
    return { url };
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async callback(
    @Query('state') state: unknown,
    @Query('code') code: unknown,
    @Req() request: AuthRequest,
    @Res() response: Response,
  ) {
    const flow = readFlow(request.cookies?.[this.cookieName]);
    if (!flow || state !== flow.state) {
      response.redirect(303, new URL('/login?telegram=error', this.origin).href);
      return;
    }
    const options = getSessionCookieOptions(this.production);
    response.clearCookie(this.cookieName, options);
    const session = request.cookies?.[SESSION_COOKIE_NAME];
    const sessionHash = isToken(session) ? hashToken(session) : null;
    const failure = new URL(flow.mode === 'link' ? '/profile' : '/login', this.origin);
    failure.searchParams.set('telegram', 'error');
    const destination = this.returnUrl(flow.returnTo);
    if (flow.mode === 'login' && destination.pathname !== '/') {
      failure.searchParams.set(
        'returnTo',
        destination.pathname + destination.search + destination.hash,
      );
      if (flow.intent) failure.searchParams.set('intent', flow.intent);
    }
    if (
      sessionHash !== flow.sessionHash ||
      typeof code !== 'string' ||
      !code ||
      code.length > 4096
    ) {
      response.redirect(303, failure.href);
      return;
    }

    try {
      const { subject, displayName } = await this.telegram.exchange(code, flow.verifier);
      if (flow.mode === 'link') {
        const owner = await this.sessions.findUser(session);
        if (!owner) throw new UnauthorizedException();
        await this.repository.linkTelegram(owner.id, subject);
        response.redirect(303, new URL('/profile?telegram=linked', this.origin).href);
        return;
      }

      const user = await this.repository.findOrCreateTelegramUser(subject, displayName);
      const { token, expiresAt } = await this.auth.createSession(user);
      response.cookie(SESSION_COOKIE_NAME, token, { ...options, expires: expiresAt });
      if (flow.intent) destination.searchParams.set('telegramIntent', flow.intent);
      response.redirect(303, destination.href);
    } catch (error) {
      if (error instanceof ConflictException) failure.searchParams.set('telegram', 'conflict');
      else if (error instanceof ForbiddenException) {
        failure.searchParams.set('telegram', 'blocked');
      } else {
        this.logger.warn('Telegram sign-in or linking failed');
      }
      response.redirect(303, failure.href);
    }
  }

  private returnUrl(path?: string): URL {
    const fallback = new URL('/', this.origin);
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return fallback;
    const url = new URL(path, fallback);
    return url.origin === fallback.origin && !url.pathname.startsWith('/api/') ? url : fallback;
  }
}
