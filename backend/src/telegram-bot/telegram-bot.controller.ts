import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Patch,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { IsIn } from 'class-validator';
import type { AuthenticatedUser } from '../auth/auth-request';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CsrfGuard } from '../auth/guards/csrf.guard';
import { SessionGuard } from '../auth/guards/session.guard';
import { TelegramBotAccounts } from './telegram-bot-accounts';
import { TelegramBotApi } from './telegram-bot-api';
import { TelegramBotService } from './telegram-bot.service';
import type { TelegramDeliveryMode } from './telegram-bot.schema';

class TelegramModeDto {
  @IsIn(['off', 'instant', 'daily'])
  mode!: TelegramDeliveryMode;
}

@Controller('telegram-bot')
export class TelegramBotWebhookController {
  constructor(
    private readonly bot: TelegramBotApi,
    private readonly updates: TelegramBotService,
  ) {}

  @Post('webhook')
  @HttpCode(204)
  async webhook(
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
    @Body() update: Parameters<TelegramBotService['handle']>[0],
  ) {
    if (!this.bot.acceptsWebhook(secret)) throw new UnauthorizedException();
    await this.updates.handle(update);
  }
}

@Controller('telegram-bot/settings')
@UseGuards(SessionGuard, CsrfGuard)
export class TelegramBotSettingsController {
  constructor(private readonly accounts: TelegramBotAccounts) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.accounts.settings(user.id);
  }

  @Post('link')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  link(@CurrentUser() user: AuthenticatedUser) {
    return this.accounts.createLink(user.id);
  }

  @Patch()
  mode(@CurrentUser() user: AuthenticatedUser, @Body() settings: TelegramModeDto) {
    return this.accounts.setMode(user.id, settings.mode);
  }

  @Delete()
  @HttpCode(204)
  async disconnect(@CurrentUser() user: AuthenticatedUser) {
    await this.accounts.disconnect(user.id);
  }
}
