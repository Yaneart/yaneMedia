import { lockUserMedia } from '../user-media/user-media-write';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseService } from '../database/database.service';
import type { FavoriteRelease } from '../media/releases/favorite-release';
import { ReleasesService } from '../media/releases/releases.service';
import { releaseNotificationChecks } from './release-notification.entity';
import { getReleaseReminder } from './release-reminder';
import { PushNotificationsService } from './push-notifications.service';

type TrackedRelease = {
  mediaRef: string;
  type: 'movie' | 'series' | 'anime';
  tmdb: string | null;
  imdb: string | null;
  shikimori: string | null;
};

const HOUR_MS = 3_600_000;
const PAGE_SIZE = 30;

@Injectable()
export class ReleaseNotificationsScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ReleaseNotificationsScheduler.name);
  private readonly stop = new AbortController();
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;

  constructor(
    private readonly database: DatabaseService,
    private readonly releases: ReleasesService,
    private readonly push: PushNotificationsService,
  ) {}

  onApplicationBootstrap() {
    this.schedule(15_000);
  }

  async onModuleDestroy() {
    clearTimeout(this.timer);
    this.stop.abort();
    await this.active;
  }

  private schedule(wait: number) {
    if (this.stop.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.active = this.scan()
        .catch(() => {
          if (!this.stop.signal.aborted) this.logger.warn('Release notification scan failed');
        })
        .finally(() => this.schedule(5 * 60_000));
    }, wait).unref();
  }

  private async scan() {
    const signal = this.stop.signal;
    let after = '';
    while (!signal.aborted) {
      const { rows } = await this.database.db.execute<TrackedRelease>(sql`
        select w.media_ref as "mediaRef", w.type, tmdb.value as tmdb, imdb.value as imdb,
          coalesce(shiki.value, mal.value) as shikimori
        from media_works w
        left join release_notification_checks checks on checks.media_ref = w.media_ref
        left join media_work_aliases tmdb on tmdb.media_ref = w.media_ref and tmdb.namespace = 'tmdb'
        left join media_work_aliases imdb on imdb.media_ref = w.media_ref and imdb.namespace = 'imdb'
        left join media_work_aliases shiki on shiki.media_ref = w.media_ref and shiki.namespace = 'shikimori'
        left join media_work_aliases mal on mal.media_ref = w.media_ref and mal.namespace = 'myAnimeList'
        where w.media_ref > ${after} and w.redirect_media_ref is null
          and (checks.next_check_at is null or checks.next_check_at <= now())
          and ((w.type = 'anime' and coalesce(shiki.value, mal.value) is not null)
            or (w.type <> 'anime' and coalesce(tmdb.value, imdb.value) is not null))
          and exists (select 1 from favorites f join users u on u.id = f.user_id
            where f.media_ref = w.media_ref and u.release_notifications_enabled)
        order by w.media_ref limit ${PAGE_SIZE}
      `);
      const anime = rows.filter((row) => row.type === 'anime');
      if (anime.length) await this.checkAnime(anime);
      const tmdb = rows.filter((row) => row.type !== 'anime');
      for (let start = 0; start < tmdb.length; start += 3) {
        signal.throwIfAborted();
        await Promise.all(tmdb.slice(start, start + 3).map((row) => this.checkTmdb(row)));
        await delay(500, undefined, { signal });
      }
      if (rows.length < PAGE_SIZE) return;
      after = rows.at(-1)!.mediaRef;
      await delay(1000, undefined, { signal });
    }
  }

  private async checkAnime(rows: TrackedRelease[]) {
    if (this.stop.signal.aborted) return;
    let result: Map<string, FavoriteRelease> | undefined;
    try {
      result = await this.releases.favoriteAnimeReleases(
        [...new Set(rows.map((row) => row.shikimori!))],
        this.requestSignal(),
      );
    } catch {
      if (!this.stop.signal.aborted) this.logger.warn('Shikimori release schedule unavailable');
    }
    if (result && !this.stop.signal.aborted) {
      for (const row of rows) await this.recordCheck(row.mediaRef, result.get(row.shikimori!));
    }
  }

  private async checkTmdb(row: TrackedRelease) {
    if (row.type === 'anime') return;
    let release: FavoriteRelease | undefined;
    try {
      release = await this.releases.favoriteTmdbRelease(
        row.type,
        row.tmdb,
        row.imdb,
        this.requestSignal(),
      );
    } catch {
      return;
    }
    if (!this.stop.signal.aborted) await this.recordCheck(row.mediaRef, release);
  }

  private requestSignal() {
    return AbortSignal.any([this.stop.signal, AbortSignal.timeout(10_000)]);
  }

  private async recordCheck(mediaRef: string, release?: FavoriteRelease) {
    const now = new Date();
    const reminder = release && getReleaseReminder(release, now);
    const db = this.database.db;
    if (reminder) {
      await db.transaction(async (tx) => {
        await lockUserMedia(tx, 'write');
        const { rowCount } = await tx.execute(sql`
          select 1 from media_works where media_ref = ${mediaRef} and redirect_media_ref is null for share
        `);
        if (!rowCount) return;
        await tx.execute(sql`
        with inserted as (
        insert into release_notifications (user_id, media_ref, event, event_key, title, poster_url, release_date, season, episode)
        select u.id, f.media_ref, ${reminder.event}, ${reminder.eventKey}, ${reminder.title},
          ${reminder.posterUrl}, ${reminder.date}, ${reminder.season}, ${reminder.episode}
        from favorites f join users u on u.id = f.user_id
        where f.media_ref = ${mediaRef} and u.release_notifications_enabled
          and (u.banned_at is null or u.banned_until <= now())
        order by u.id for share of u
        on conflict (user_id, media_ref, event_key) do nothing
        returning id, user_id, event, release_date
        )
        insert into push_deliveries (notification_id, session_hash, release_date)
        select i.id, p.session_hash, i.release_date
        from inserted i join users u on u.id = i.user_id
        join sessions s on s.user_id = i.user_id and s.expires_at > now()
        join push_subscriptions p on p.session_hash = s.token_hash
        where p.vapid_public_key = ${this.push.publicKey} and u.push_notifications_enabled
          and i.event = 'episode-tomorrow'
        for key share of p
        `);
        await tx.execute(sql`
          update release_notifications n
          set release_date = ${reminder.date}, title = ${reminder.title},
            poster_url = ${reminder.posterUrl}, created_at = now(), read_at = null,
            cleared_at = null, clear_batch = null
          from favorites f join users u on u.id = f.user_id
          where f.media_ref = ${mediaRef} and n.user_id = u.id and n.media_ref = f.media_ref
            and n.event_key = ${reminder.eventKey} and n.release_date <> ${reminder.date}::date
            and u.release_notifications_enabled and (u.banned_at is null or u.banned_until <= now())
        `);
      });
    }
    const pastMovie =
      release?.type === 'movie' &&
      release.date &&
      Date.parse(release.date) < now.getTime() - 2 * 86_400_000;
    const nextCheckAt = new Date(now.getTime() + (pastMovie ? 168 : 4) * HOUR_MS);
    await db
      .insert(releaseNotificationChecks)
      .values({ mediaRef, nextCheckAt })
      .onConflictDoUpdate({ target: releaseNotificationChecks.mediaRef, set: { nextCheckAt } });
  }
}
