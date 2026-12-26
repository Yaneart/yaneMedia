import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from '../auth/auth.module';
import { AppConfigModule } from '../config/config.module';
import { ContinueWatchingModule } from '../continue-watching/continue-watching.module';
import { DatabaseModule } from '../database/database.module';
import { FavoritesModule } from '../favorites/favorites.module';
import { MediaModule } from '../media/media.module';
import { TelegramBotAccounts } from './telegram-bot-accounts';
import { TelegramBotApi } from './telegram-bot-api';
import { TelegramBotDelivery } from './telegram-bot-delivery';
import { TelegramBotPolling } from './telegram-bot-polling';
import {
  TelegramBotSettingsController,
  TelegramBotWebhookController,
} from './telegram-bot.controller';
import { TelegramBotService } from './telegram-bot.service';

@Module({
  imports: [
    AuthModule,
    AppConfigModule,
    DatabaseModule,
    MediaModule,
    ContinueWatchingModule,
    FavoritesModule,
    ThrottlerModule.forRoot({ throttlers: [{ limit: 5, ttl: 60_000 }] }),
  ],
  exports: [TelegramBotApi],
  controllers: [TelegramBotSettingsController, TelegramBotWebhookController],
  providers: [
    TelegramBotAccounts,
    TelegramBotApi,
    TelegramBotDelivery,
    TelegramBotPolling,
    TelegramBotService,
  ],
})
export class TelegramBotModule {}
