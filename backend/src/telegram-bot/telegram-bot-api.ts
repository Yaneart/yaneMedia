import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

export type BotButton = { text: string } & ({ url: string } | { callback_data: string });

export class TelegramBotError extends Error {
  constructor(readonly status: number) {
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

  acceptsWebhook(secret: string | undefined) {
    const expected = this.config.get<string>('TELEGRAM_BOT_WEBHOOK_SECRET');
    if (!this.enabled || !expected || !secret) return false;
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

  send(chatId: string, message: string, buttons: BotButton[][] = []) {
    return this.request('sendMessage', {
      chat_id: chatId,
      text: message,
      protect_content: true,
      link_preview_options: { is_disabled: true },
      ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}),
    });
  }

  answer(id: string, text?: string) {
    return this.request('answerCallbackQuery', { callback_query_id: id, text });
  }

  private async request(method: 'sendMessage' | 'answerCallbackQuery', body: object) {
    const token = this.config.getOrThrow<string>('TELEGRAM_BOT_TOKEN');
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new TelegramBotError(response.status);
      if (!((await response.json()) as { ok?: boolean }).ok) throw new TelegramBotError(502);
    } catch (error) {
      throw error instanceof TelegramBotError ? error : new TelegramBotError(502);
    }
  }
}
