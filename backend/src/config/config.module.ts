import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import Joi from 'joi';

const torrServerOriginSchema = Joi.string()
  .uri({ scheme: ['http', 'https'] })
  .custom((value: string, helpers) => {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || url.origin !== value) {
      return helpers.error('any.invalid');
    }
    return value;
  });
const secretFileSchema = Joi.string().trim().min(1);
const mediaEgressSocketSchema = Joi.string()
  .trim()
  .pattern(/^\/.{1,104}$/)
  .allow('')
  .optional();

export const appConfigValidationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'production').default('development'),
  PORT: Joi.number().port().default(3000),
  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .required(),
  SESSION_TTL_DAYS: Joi.number().integer().min(1).max(365).default(30),
  TURN_HOST: Joi.string().hostname().empty('').optional(),
  TURN_CONFIG_FILE: secretFileSchema.empty('').optional(),
  CURSOR_SECRET: Joi.string().min(32).optional(),
  PASSWORD_RESET_MIN_RESPONSE_MS: Joi.number().integer().min(0).max(5000).default(500),
  SMTP_HOST: Joi.string().trim().hostname().allow('').optional(),
  SMTP_PORT: Joi.number().port().empty('').min(1).default(587),
  SMTP_USER: Joi.string().trim().allow('').optional(),
  SMTP_PASSWORD: Joi.string().allow('').optional(),
  MAIL_FROM: Joi.string().trim().allow('').optional(),
  TELEGRAM_CLIENT_ID: Joi.string().trim().pattern(/^\d+$/).empty('').optional(),
  TELEGRAM_BOT_TOKEN: Joi.string()
    .trim()
    .pattern(/^\d+:[\w-]{25,}$/)
    .empty('')
    .optional(),
  TELEGRAM_BOT_USERNAME: Joi.string()
    .trim()
    .pattern(/^[a-z][a-z0-9_]{2,29}bot$/i)
    .empty('')
    .optional(),
  TELEGRAM_BOT_WEBHOOK_SECRET: Joi.string()
    .trim()
    .pattern(/^[\w-]{32,256}$/)
    .empty('')
    .optional(),
  TELEGRAM_BOT_SITE_ORIGIN: torrServerOriginSchema
    .custom((value: string, helpers) =>
      value.startsWith('https://') ? value : helpers.error('any.invalid'),
    )
    .empty('')
    .optional(),
  TELEGRAM_BOT_UPDATES: Joi.string().valid('webhook', 'polling').default('webhook'),
  TELEGRAM_CLIENT_SECRET: Joi.string().trim().empty('').optional(),
  TELEGRAM_REDIRECT_URI: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .custom((value: string, helpers) => {
      const url = new URL(value);
      if (
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== '/api/v1/auth/telegram/callback' ||
        (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))
      ) {
        return helpers.error('any.invalid');
      }
      return value;
    })
    .empty('')
    .optional(),
  WEB_PUSH_PUBLIC_KEY: Joi.string()
    .trim()
    .pattern(/^[\w-]{87}$/)
    .empty('')
    .optional(),
  WEB_PUSH_PRIVATE_KEY: Joi.string()
    .trim()
    .pattern(/^[\w-]{43}$/)
    .empty('')
    .optional(),
  WEB_PUSH_CONTACT: Joi.string()
    .trim()
    .uri({ scheme: ['mailto', 'https'] })
    .empty('')
    .optional(),
  MEDIA_ASSETS_ROOT: Joi.string().trim().min(1).default('./storage/media-assets'),
  MEDIA_EGRESS_SOCKET: mediaEgressSocketSchema,
  MEDIA_EGRESS_DIRECT_SOCKET: mediaEgressSocketSchema,
  MEDIA_ASSET_CLEANUP_GRACE_DAYS: Joi.number().integer().min(1).max(3650).default(30),
  PROFILE_ASSETS_ROOT: Joi.string().trim().min(1).default('./storage/profile-assets'),
  PLAYBACK_AD_VIDEOS_ROOT: Joi.string().trim().min(1).default('./storage/playback-ad-videos'),
  PROFILE_ASSET_CLEANUP_GRACE_HOURS: Joi.number().integer().min(1).max(8760).default(24),
  TMDB_API_KEY: Joi.string().trim().max(4096).allow('').optional(),
  MEDIA_ENGINE_SHIKIMORI_USER_AGENT: Joi.string().trim().max(512).allow('').optional(),
  KODIK_API_KEY: Joi.string().trim().max(4096).allow('').optional(),
  VEOVEO_API_KEY: Joi.string().trim().max(4096).allow('').optional(),
  COLLAPS_API_KEY: Joi.string().trim().max(4096).allow('').optional(),
  ALOHA_API_KEY: Joi.string().trim().max(4096).allow('').optional(),
  MIRAGE_API_KEY: Joi.string().trim().max(4096).allow('').optional(),
  FILMIX_API_KEY: Joi.string().trim().max(512).pattern(/^\S*$/).allow('').optional(),
  FILMIX_API_BASE_URL: Joi.string()
    .trim()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  FRONTEND_ORIGIN: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .custom((value: string, helpers) => {
      if (value.includes('*') || new URL(value).origin !== value) {
        return helpers.error('any.invalid');
      }

      return value;
    })
    .required(),
  SEO_TEMPLATE_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .optional(),
  TORRENT_STREAMING_ENABLED: Joi.boolean().truthy('true').falsy('false').default(false),
  TORRSERVER_BASE_URL: Joi.when('TORRENT_STREAMING_ENABLED', {
    is: true,
    then: torrServerOriginSchema.required(),
    otherwise: torrServerOriginSchema.optional(),
  }),
  TORRSERVER_USERNAME_FILE: Joi.when('TORRENT_STREAMING_ENABLED', {
    is: true,
    then: secretFileSchema.required(),
    otherwise: secretFileSchema.optional(),
  }),
  TORRSERVER_PASSWORD_FILE: Joi.when('TORRENT_STREAMING_ENABLED', {
    is: true,
    then: secretFileSchema.required(),
    otherwise: secretFileSchema.optional(),
  }),
  TORRENT_IDEMPOTENCY_SECRET_FILE: Joi.when('TORRENT_STREAMING_ENABLED', {
    is: true,
    then: secretFileSchema.required(),
    otherwise: secretFileSchema.optional(),
  }),
  TORRSERVER_CONNECT_TIMEOUT_MS: Joi.number().integer().min(100).max(30_000).default(3_000),
  TORRSERVER_HEADERS_TIMEOUT_MS: Joi.number().integer().min(100).max(120_000).default(30_000),
  TORRSERVER_BODY_TIMEOUT_MS: Joi.number().integer().min(100).max(120_000).default(30_000),
  TORRSERVER_METADATA_TIMEOUT_MS: Joi.number().integer().min(1_000).max(180_000).default(120_000),
  JACRED_BASE_URL: torrServerOriginSchema.allow('').optional(),
  JACRED_FALLBACK_URLS: Joi.string()
    .allow('')
    .custom((value: string, helpers) => {
      const urls = value.split(',').map((url) => url.trim());
      if (urls.length > 2 || urls.some((url) => torrServerOriginSchema.validate(url).error))
        return helpers.error('any.invalid');
      return value;
    })
    .optional(),
  KNABEN_BASE_URL: torrServerOriginSchema.allow('').optional(),
})
  .and('TURN_HOST', 'TURN_CONFIG_FILE')
  .and('WEB_PUSH_PUBLIC_KEY', 'WEB_PUSH_PRIVATE_KEY', 'WEB_PUSH_CONTACT')
  .and(
    'TELEGRAM_BOT_TOKEN',
    'TELEGRAM_BOT_USERNAME',
    'TELEGRAM_BOT_WEBHOOK_SECRET',
    'TELEGRAM_BOT_SITE_ORIGIN',
  )
  .and('TELEGRAM_CLIENT_ID', 'TELEGRAM_CLIENT_SECRET', 'TELEGRAM_REDIRECT_URI');

@Module({
  imports: [
    ConfigModule.forRoot({
      cache: true,
      validationSchema: appConfigValidationSchema,
    }),
  ],
  exports: [ConfigModule],
})
export class AppConfigModule {}
