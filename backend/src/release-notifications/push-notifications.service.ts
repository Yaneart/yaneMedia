import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import { createECDH } from 'node:crypto';
import { sendNotification } from 'web-push';
import { DatabaseService } from '../database/database.service';
import { artworkUrl, ExternalArtworkService } from '../media/assets/external-artwork.service';

type Subscription = { endpoint: string; auth: string; p256dh: string };
export function releaseBody(message: Pick<Delivery, 'event' | 'episode' | 'season'>) {
  if (message.event === 'movie-soon') return 'Премьера через три дня';
  if (message.event === 'movie-today') return 'Сегодня премьера фильма';
  const episode = message.episode ? `${message.episode}-я серия` : 'новая серия';
  const season = message.season ? ` ${message.season}-го сезона` : '';
  return `Завтра выйдет ${episode}${season}`;
}

type Social = { id: string; title: string; body: string; path: string; ttl: number };
type Delivery = Subscription & {
  id: string;
  sessionHash: string;
  slug: string;
  event: string;
  title: string;
  season: number | null;
  episode: number | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  releaseDate: string;
  ttl: number;
  canSend: boolean;
};

export function isPushEndpoint(value: string) {
  if (value.includes('\0')) return false;
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) {
    return false;
  }
  return (
    url.hostname === 'fcm.googleapis.com' ||
    url.hostname === 'updates.push.services.mozilla.com' ||
    url.hostname.endsWith('.push.apple.com') ||
    url.hostname.endsWith('.notify.windows.com')
  );
}

// The session may expire while the statement waits for the row lock.
function lockedOwner(sessionHash: string) {
  return sql`with locked as materialized (
    select user_id, expires_at from sessions where token_hash = ${sessionHash} for update
  ) select user_id from locked where expires_at > clock_timestamp()`;
}

@Injectable()
export class PushNotificationsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PushNotificationsService.name);
  private readonly vapid?: { subject: string; publicKey: string; privateKey: string };
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;

  constructor(
    private readonly database: DatabaseService,
    config: ConfigService,
    private readonly artwork: ExternalArtworkService,
  ) {
    const publicKey = config.get<string>('WEB_PUSH_PUBLIC_KEY');
    const privateKey = config.get<string>('WEB_PUSH_PRIVATE_KEY');
    const subject = config.get<string>('WEB_PUSH_CONTACT');
    if (publicKey && privateKey && subject) {
      const key = createECDH('prime256v1');
      try {
        key.setPrivateKey(Buffer.from(privateKey, 'base64url'));
        if (key.getPublicKey().toString('base64url') === publicKey) {
          this.vapid = { publicKey, privateKey, subject };
        }
      } catch {
        // Avoid including configuration values in the diagnostic.
      }
      if (!this.vapid) throw new Error('Invalid Web Push key pair');
    }
  }

  get publicKey() {
    return this.vapid?.publicKey ?? null;
  }

  async settings(userId: string, sessionHash: string) {
    const { rows } = await this.database.db.execute<{ enabled: boolean; subscribed: boolean }>(sql`
      select u.push_notifications_enabled as enabled,
        exists (select 1 from push_subscriptions where session_hash = ${sessionHash}
          and vapid_public_key = ${this.publicKey}) as subscribed
      from users u where u.id = ${userId}
    `);
    return { ...rows[0], publicKey: this.publicKey };
  }

  async setEnabled(sessionHash: string, enabled: boolean) {
    const { rowCount } = await this.database.db.execute(sql`
      update users set push_notifications_enabled = ${enabled}
      where id = (${lockedOwner(sessionHash)})
    `);
    if (!rowCount) throw new ConflictException();
    return { enabled };
  }

  async subscribe(sessionHash: string, { endpoint, auth, p256dh }: Subscription) {
    const publicKey = this.publicKey;
    if (!publicKey) throw new ServiceUnavailableException();
    if (!isPushEndpoint(endpoint) || !p256dh.startsWith('B')) {
      throw new BadRequestException('Unsupported push subscription');
    }
    await this.database.db.transaction(async (tx) => {
      const { rowCount } = await tx.execute(lockedOwner(sessionHash));
      if (!rowCount) throw new ConflictException();
      await tx.execute(sql`
        delete from push_subscriptions
        where (session_hash = ${sessionHash} and (endpoint, auth, p256dh, vapid_public_key) <> (${endpoint}, ${auth}, ${p256dh}, ${publicKey}))
          or (session_hash <> ${sessionHash} and (endpoint, auth, p256dh) = (${endpoint}, ${auth}, ${p256dh}))
      `);
      await tx.execute(sql`
        insert into push_subscriptions (session_hash, endpoint, auth, p256dh, vapid_public_key)
        values (${sessionHash}, ${endpoint}, ${auth}, ${p256dh}, ${publicKey})
        on conflict do nothing
      `);
      const subscription = await tx.execute(sql`
        select 1 from push_subscriptions where session_hash = ${sessionHash} and endpoint = ${endpoint}
      `);
      if (!subscription.rowCount) throw new ConflictException('Push subscription is unavailable');
    });
  }

  onApplicationBootstrap() {
    if (!this.vapid) return;
    this.timer = setInterval(() => {
      this.active ??= this.deliver()
        .catch(() => this.logger.warn('Web Push queue processing failed'))
        .finally(() => {
          this.active = undefined;
        });
    }, 15_000).unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.active;
  }

  private async deliver() {
    const { rows } = await this.database.db.execute<Delivery>(sql`
      with due as (
        select d.notification_id, d.session_hash from push_deliveries d
        where d.available_at <= now()
        order by d.available_at limit 30 for update skip locked
      ), claimed as (
        delete from push_deliveries d using due
        where (d.notification_id, d.session_hash) = (due.notification_id, due.session_hash)
        returning d.*
      )
      select n.id, d.session_hash as "sessionHash", p.endpoint, p.auth, p.p256dh, w.slug, n.event,
        n.title, n.season, n.episode, n.poster_url as "posterUrl", artwork.source_url as "backdropUrl",
        d.release_date::text as "releaseDate",
        greatest(0, floor(extract(epoch from (((d.release_date + case n.event when 'movie-today' then 1 when 'movie-soon' then -2 else 0 end)::timestamp at time zone 'Europe/Moscow') - now()))))::int as ttl,
        (s.expires_at > now() and p.vapid_public_key = ${this.publicKey}
          and u.push_notifications_enabled and u.release_notifications_enabled
          and not ('release.push' = any(u.muted_notifications))
          and (u.banned_at is null or u.banned_until <= now()) and n.release_date = d.release_date
          and n.cleared_at is null and w.redirect_media_ref is null
          and exists (select 1 from favorites f where f.user_id = u.id and f.media_ref = n.media_ref)) as "canSend"
      from claimed d join release_notifications n on n.id = d.notification_id
      join push_subscriptions p on p.session_hash = d.session_hash
      join sessions s on s.token_hash = p.session_hash and s.user_id = n.user_id
      join users u on u.id = n.user_id join media_works w on w.media_ref = n.media_ref
      left join lateral (
        select asset.source_url from media_work_aliases alias
        join media_catalog_identities identity on identity.external_media_ref = alias.namespace || ':' || alias.value
        join catalog_revisions revision on revision.id = identity.revision_id and revision.status = 'published'
        join media_catalog_items item on item.revision_id = revision.id and item.media_ref = identity.media_ref
        join media_assets asset on asset.id = item.backdrop_asset_id
        where alias.media_ref = n.media_ref and item.active and item.status = 'ready'
        order by alias.namespace, alias.value limit 1
      ) artwork on true
    `);
    for (let offset = 0; offset < rows.length; offset += 10) {
      await Promise.all(rows.slice(offset, offset + 10).map((row) => this.send(row)));
    }
  }

  private imageFor({ backdropUrl, posterUrl }: Delivery) {
    for (const [source, width] of [
      [backdropUrl, 780],
      [posterUrl, 342],
    ] as const) {
      if (!source) continue;
      const direct = source.startsWith('/api/v1/media/artwork/external?')
        ? new URL(source, 'https://localhost').searchParams.get('url')
        : source;
      const url = direct && artworkUrl(direct);
      if (!url) continue;
      if (url.hostname === 'image.tmdb.org' || url.hostname === 'media.themoviedb.org') {
        url.pathname = url.pathname.replace(/^\/t\/p\/(?:original|w\d+)\//, `/t/p/w${width}/`);
      }
      const image = this.artwork.publicUrl(url.href);
      if (image.length <= 1536) return image;
    }
  }

  async sendSocial(user: string, notice: Social) {
    if (!this.publicKey) return;
    const { rows } = await this.database.db.execute<Subscription & { sessionHash: string }>(sql`
      select p.session_hash as "sessionHash", p.endpoint, p.auth, p.p256dh from push_subscriptions p
      join sessions s on s.token_hash = p.session_hash
      join users u on u.id = s.user_id
      where s.user_id = ${user} and s.expires_at > now() and u.push_notifications_enabled
        and p.vapid_public_key = ${this.publicKey} and (u.banned_at is null or u.banned_until <= now())
    `);
    const { id: tag, title, body, path } = notice;
    await Promise.all(
      rows
        .filter((row) => isPushEndpoint(row.endpoint))
        .map((row) =>
          this.transmit({ ...row, ...notice }, JSON.stringify({ tag, title, body, path })),
        ),
    );
  }

  private async send(message: Delivery) {
    if (!message.canSend || message.ttl < 30 || !isPushEndpoint(message.endpoint)) return;
    const { id } = message;
    const payload = JSON.stringify({
      tag: id,
      title: message.title,
      body: releaseBody(message),
      path: `/media/${encodeURIComponent(message.slug)}`,
      image: this.imageFor(message),
    });
    await this.transmit(message, payload);
  }

  private async transmit(
    message: Delivery | (Subscription & Social & { sessionHash: string }),
    payload: string,
  ) {
    const { endpoint, auth, p256dh, id, sessionHash } = message;
    try {
      await sendNotification({ endpoint, keys: { auth, p256dh } }, payload, {
        vapidDetails: this.vapid,
        TTL: message.ttl,
        topic: id.replaceAll('-', ''),
        timeout: 5000,
      });
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await this.database.db.execute(sql`
          delete from push_subscriptions where session_hash = ${sessionHash} and endpoint = ${endpoint}
            and auth = ${auth} and p256dh = ${p256dh} and vapid_public_key = ${this.publicKey}
        `);
      } else {
        // A timeout can follow successful delivery, so only a clear rate-limit rejection is retried.
        if ('releaseDate' in message && status === 429 && message.ttl > 300) {
          await this.database.db.execute(sql`
            insert into push_deliveries (notification_id, session_hash, release_date, available_at)
            select n.id, p.session_hash, n.release_date, now() + interval '5 minutes'
            from release_notifications n join push_subscriptions p on p.session_hash = ${sessionHash}
            where n.id = ${id} and n.release_date = ${message.releaseDate}::date and p.endpoint = ${endpoint}
            on conflict do nothing
          `);
        }
        this.logger.warn(
          status ? `Web Push provider returned HTTP ${status}` : 'Web Push request failed',
        );
      }
    }
  }
}
