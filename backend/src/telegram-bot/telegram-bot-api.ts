import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { BotUpdate } from './telegram-bot.service';

export type BotButton = { text: string } & ({ url: string } | { callback_data: string });

export class TelegramBotError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter?: number,
  ) {
    super('Telegram Bot API request failed');
  }
}

@Injectable()
export class TelegramBotApi {
  constructor(private readonly config: ConfigService) {}

  get username() {
    return this.config.get<string>('TELEGRAM_BOT_USERNAME');
  }

  get enabled() {
    return Boolean(
      this.config.get('TELEGRAM_BOT_TOKEN') &&
      this.username &&
      this.config.get('TELEGRAM_BOT_WEBHOOK_SECRET') &&
      this.config.get('TELEGRAM_BOT_SITE_ORIGIN'),
    );
  }

  get usesPolling() {
    return this.config.get('TELEGRAM_BOT_UPDATES') === 'polling';
  }

  acceptsWebhook(secret: string | undefined) {
    const expected = this.config.get<string>('TELEGRAM_BOT_WEBHOOK_SECRET');
    if (!this.enabled || this.usesPolling || !expected || !secret) return false;
    const bytes = Buffer.from(secret);
    const target = Buffer.from(expected);
    return bytes.length === target.length && timingSafeEqual(bytes, target);
  }

  siteUrl(path: string) {
    return new URL(path, this.config.getOrThrow<string>('TELEGRAM_BOT_SITE_ORIGIN')).href;
  }

  mediaUrl(slug: string, episode?: number | null, season?: number | null) {
    const url = new URL(this.siteUrl('/media/' + encodeURIComponent(slug)));
    if (episode) url.searchParams.set('episode', String(episode));
    if (season !== undefined && season !== null) url.searchParams.set('season', String(season));
    return url.href;
  }

  action(userId: string, data: string) {
    const secret = this.config.getOrThrow<string>('TELEGRAM_BOT_WEBHOOK_SECRET');
    const signature = createHmac('sha256', secret)
      .update(`${userId}:${data}`)
      .digest('base64url')
      .slice(0, 12);
    return `${data}:${signature}`;
  }

  async send(chatId: string, message: string, buttons: BotButton[][] = [], editMessageId?: number) {
    await this.request(editMessageId === undefined ? 'sendMessage' : 'editMessageText', {
      chat_id: chatId,
      text: message,
      link_preview_options: { is_disabled: true },
      ...(editMessageId === undefined ? { protect_content: true } : { message_id: editMessageId }),
      ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}),
    });
  }

  async answer(id: string, text?: string) {
    await this.request('answerCallbackQuery', { callback_query_id: id, text });
  }

  async getUpdates(offset: number | undefined, signal: AbortSignal) {
    const updates = await this.request<Array<BotUpdate & { update_id: number }>>(
      'getUpdates',
      { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] },
      AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
    );
    if (!Array.isArray(updates)) throw new TelegramBotError(502);
    return updates;
  }

  private async request<T>(
    method: 'sendMessage' | 'editMessageText' | 'answerCallbackQuery' | 'getUpdates',
    body: object,
    signal = AbortSignal.timeout(5_000),
  ) {
    const token = this.config.getOrThrow<string>('TELEGRAM_BOT_TOKEN');
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (response.status === 429) {
        const data = (await response.json().catch(() => null)) as {
          parameters?: { retry_after?: number };
        } | null;
        throw new TelegramBotError(429, data?.parameters?.retry_after);
      }
      if (!response.ok) throw new TelegramBotError(response.status);
      const data = (await response.json()) as { ok?: boolean; result: T };
      if (!data.ok) throw new TelegramBotError(502);
      return data.result;
    } catch (error) {
      throw error instanceof TelegramBotError ? error : new TelegramBotError(502);
    }
  }
}
