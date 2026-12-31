import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, asc, eq, getTableColumns, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { playbackAdSettings } from './playback-ad-settings.entity';
import { playbackAdClips, playbackAdImpressions } from './playback-ad-statistics.entity';
import { PlaybackAdVideoStore } from './playback-ad-video.store';
import type {
  ActivePlaybackAdsDto,
  PlaybackAdEventDto,
  PlaybackAdSettingsDto,
  PlaybackAdStatisticsParamsDto,
} from './playback-ads.dto';

const defaults: PlaybackAdSettingsDto = {
  enabled: false,
  videoUrls: [],
  prerollEnabled: true,
  midrollEnabled: false,
  skipAfterSeconds: 8,
  midrollIntervalMinutes: 30,
};

const { id, ...settingsColumns } = getTableColumns(playbackAdSettings);

function clipId(videoUrl: string) {
  return createHash('sha256').update(videoUrl).digest('hex');
}

function normalizeHttpsUrl(input: string, message: string): string {
  const value = input.trim();
  const url = URL.parse(value);
  if (
    !/^https:\/\/[^/?#]/i.test(value) ||
    value.includes('\0') ||
    /[\s\\]/.test(value) ||
    !url ||
    url.username ||
    url.password
  ) {
    throw new BadRequestException(message);
  }
  return value;
}

function normalizeClickUrls(input: PlaybackAdSettingsDto): (string | null)[] | undefined {
  if (input.clickUrls === undefined) return;
  if (input.clickUrls.length !== input.videoUrls.length) {
    throw new BadRequestException(
      'Для каждого ролика укажите ссылку для перехода или оставьте поле пустым.',
    );
  }
  const message = 'Укажите HTTPS-ссылку для перехода по рекламе.';
  const urls = input.clickUrls.map((url) => {
    if (url === null) return null;
    if (typeof url !== 'string' || url.length > 4096) throw new BadRequestException(message);
    return normalizeHttpsUrl(url, message);
  });
  return urls.some(Boolean) ? urls : undefined;
}

@Injectable()
export class PlaybackAdsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly videos: PlaybackAdVideoStore,
  ) {}

  async getSettings(): Promise<PlaybackAdSettingsDto> {
    const [settings] = await this.database.db
      .select(settingsColumns)
      .from(playbackAdSettings)
      .limit(1);
    if (!settings) return defaults;
    const { clickUrls, ...config } = settings;
    return clickUrls ? { ...config, clickUrls } : config;
  }

  async getActiveConfig(): Promise<ActivePlaybackAdsDto | null> {
    const { enabled, ...settings } = await this.getSettings();
    return enabled && settings.videoUrls.length > 0
      ? { ...settings, clipIds: settings.videoUrls.map(clipId) }
      : null;
  }

  async recordEvent(input: PlaybackAdEventDto): Promise<void> {
    const started = input.event === 'start';
    const outcome = started ? null : input.event;
    // Keep one row per attempted clip. The start and outcome can arrive in either order.
    await this.database.db.execute(sql`
      INSERT INTO ${playbackAdImpressions} (id, clip_id, placement, started, outcome)
      SELECT ${input.impressionId}::uuid, ${playbackAdClips.id},
        ${input.placement}::playback_ad_placement, ${started}::boolean,
        ${outcome}::playback_ad_outcome
      FROM ${playbackAdClips}
      WHERE ${playbackAdClips.id} = ${input.clipId}
      ON CONFLICT (id) DO UPDATE SET
        started = ${playbackAdImpressions.started} OR excluded.started,
        outcome = coalesce(${playbackAdImpressions.outcome}, excluded.outcome)
      WHERE ${playbackAdImpressions.clipId} = excluded.clip_id
        AND ${playbackAdImpressions.placement} = excluded.placement
    `);
  }

  getStatistics() {
    const { started, outcome, placement } = playbackAdImpressions;
    return this.database.db
      .select({
        clipId: playbackAdClips.id,
        videoUrl: playbackAdClips.videoUrl,
        placement,
        starts: sql<number>`count(*) filter (where ${started})`.mapWith(Number),
        skips: sql<number>`count(*) filter (where ${outcome} = 'skip')`.mapWith(Number),
        completions: sql<number>`count(*) filter (where ${outcome} = 'complete')`.mapWith(Number),
        errors: sql<number>`count(*) filter (where ${outcome} = 'error')`.mapWith(Number),
      })
      .from(playbackAdImpressions)
      .innerJoin(playbackAdClips, eq(playbackAdImpressions.clipId, playbackAdClips.id))
      .groupBy(playbackAdClips.id, placement)
      .orderBy(asc(playbackAdClips.videoUrl), asc(placement));
  }

  async deleteStatistics({ clipId, placement }: PlaybackAdStatisticsParamsDto): Promise<void> {
    await this.database.db
      .delete(playbackAdImpressions)
      .where(
        and(
          eq(playbackAdImpressions.clipId, clipId),
          eq(playbackAdImpressions.placement, placement),
        ),
      );
  }

  async saveSettings(input: PlaybackAdSettingsDto): Promise<PlaybackAdSettingsDto> {
    const videoUrls: string[] = [];
    for (const inputUrl of input.videoUrls) {
      const url = inputUrl.trim();
      if (url.startsWith('/')) {
        if (!(await this.videos.hasUrl(url))) {
          throw new BadRequestException('Загруженный ролик не найден. Выберите файл заново.');
        }
        videoUrls.push(url);
      } else {
        videoUrls.push(normalizeHttpsUrl(url, 'Укажите прямую HTTPS-ссылку на рекламное видео.'));
      }
    }
    const clickUrls = normalizeClickUrls(input);
    if (input.enabled && videoUrls.length === 0) {
      throw new BadRequestException('Добавьте хотя бы один рекламный ролик.');
    }
    if (input.enabled && !input.prerollEnabled && !input.midrollEnabled) {
      throw new BadRequestException('Выберите хотя бы один режим показа.');
    }

    const settings = { ...input, videoUrls, clickUrls };
    const saved = { ...settings, clickUrls: clickUrls ?? null };
    await this.database.db.transaction(async (tx) => {
      if (videoUrls.length > 0) {
        await tx
          .insert(playbackAdClips)
          .values(
            [...new Set(videoUrls)].sort().map((videoUrl) => ({ id: clipId(videoUrl), videoUrl })),
          )
          .onConflictDoNothing();
      }
      await tx
        .insert(playbackAdSettings)
        .values({ id: 1, ...saved })
        .onConflictDoUpdate({ target: id, set: saved });
    });
    return settings;
  }
}
