import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { setTimeout } from 'node:timers/promises';
import { TelegramBotApi, TelegramBotError } from './telegram-bot-api';
import { TelegramBotService } from './telegram-bot.service';

@Injectable()
export class TelegramBotPolling implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TelegramBotPolling.name);
  private readonly stop = new AbortController();
  private active?: Promise<void>;

  constructor(
    private readonly bot: TelegramBotApi,
    private readonly updates: TelegramBotService,
  ) {}

  onApplicationBootstrap() {
    if (this.bot.enabled && this.bot.usesPolling) this.active = this.poll(this.stop.signal);
  }

  async onModuleDestroy() {
    this.stop.abort();
    await this.active;
  }

  private async poll(signal: AbortSignal) {
    let offset: number | undefined;
    while (!signal.aborted) {
      try {
        const batch = await this.bot.getUpdates(offset, signal);
        // A successful fetch confirms the previous offset, even when the queue is empty.
        if (!batch.length) offset = undefined;
        for (const update of batch) {
          if (signal.aborted) return;
          await this.updates.handle(update);
          offset = update.update_id + 1;
        }
      } catch (error) {
        if (signal.aborted) return;
        const status = error instanceof TelegramBotError ? error.status : undefined;
        this.logger.warn(
          status ? `Telegram polling failed (HTTP ${status})` : 'Telegram polling failed',
        );
        const backoff = error instanceof TelegramBotError ? (error.retryAfter ?? 5) : 5;
        await setTimeout(Math.max(5, backoff) * 1_000, undefined, { signal }).catch(
          () => undefined,
        );
      }
    }
  }
}
