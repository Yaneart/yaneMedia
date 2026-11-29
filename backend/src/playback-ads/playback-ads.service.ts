import { BadRequestException, Injectable } from '@nestjs/common';
import { getTableColumns } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { playbackAdSettings } from './playback-ad-settings.entity';
import type { ActivePlaybackAdsDto, PlaybackAdSettingsDto } from './playback-ads.dto';

const defaults: PlaybackAdSettingsDto = {
  enabled: false,
  videoUrls: [],
  prerollEnabled: true,
  midrollEnabled: false,
  skipAfterSeconds: 8,
  midrollIntervalMinutes: 30,
};

const { id, ...settingsColumns } = getTableColumns(playbackAdSettings);

function normalizeVideoUrl(input: string): string {
  const value = input.trim();
  const url = URL.parse(value);
  if (
    !/^https:\/\/[^/?#]/i.test(value) ||
    /[\s\\]/.test(value) ||
    !url ||
    url.username ||
    url.password
  ) {
    throw new BadRequestException('Укажите прямую HTTPS-ссылку на рекламное видео.');
  }
  return value;
}

@Injectable()
export class PlaybackAdsService {
  constructor(private readonly database: DatabaseService) {}

  async getSettings(): Promise<PlaybackAdSettingsDto> {
    const [settings] = await this.database.db
      .select(settingsColumns)
      .from(playbackAdSettings)
      .limit(1);
    return settings ?? defaults;
  }

  async getActiveConfig(): Promise<ActivePlaybackAdsDto | null> {
    const { enabled, ...settings } = await this.getSettings();
    return enabled && settings.videoUrls.length > 0 ? settings : null;
  }

  async saveSettings(input: PlaybackAdSettingsDto): Promise<PlaybackAdSettingsDto> {
    const videoUrls = input.videoUrls.map(normalizeVideoUrl);
    if (input.enabled && videoUrls.length === 0) {
      throw new BadRequestException('Добавьте хотя бы один рекламный ролик.');
    }
    if (input.enabled && !input.prerollEnabled && !input.midrollEnabled) {
      throw new BadRequestException('Выберите хотя бы один режим показа.');
    }

    const settings = { ...input, videoUrls };
    await this.database.db
      .insert(playbackAdSettings)
      .values({ id: 1, ...settings })
      .onConflictDoUpdate({ target: id, set: settings });
    return settings;
  }
}
