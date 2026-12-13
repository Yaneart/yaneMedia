import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { DISPLAY_NAME_WITHOUT_EMOJI_PATTERN } from '../users/display-name';

const ISSUER = 'https://oauth.telegram.org';
const jwks = createRemoteJWKSet(new URL('/.well-known/jwks.json', ISSUER), {
  timeoutDuration: 5_000,
});

@Injectable()
export class TelegramLoginService {
  constructor(private readonly config: ConfigService) {}

  private get settings() {
    const clientId = this.config.get<string>('TELEGRAM_CLIENT_ID');
    const secret = this.config.get<string>('TELEGRAM_CLIENT_SECRET');
    const redirectUri = this.config.get<string>('TELEGRAM_REDIRECT_URI');
    return clientId && secret && redirectUri ? { clientId, secret, redirectUri } : null;
  }

  get enabled(): boolean {
    return this.settings !== null;
  }

  authorizationUrl(state: string, verifier: string): string {
    const config = this.settings;
    if (!config) throw new ServiceUnavailableException('Вход через Telegram недоступен.');

    const url = new URL('/auth', ISSUER);
    url.search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      response_type: 'code',
      scope: 'openid profile',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    return url.toString();
  }

  async exchange(code: string, verifier: string) {
    const config = this.settings;
    if (!config) throw new ServiceUnavailableException('Вход через Telegram недоступен.');

    const response = await fetch(new URL('/token', ISSUER), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000),
      headers: {
        Authorization:
          'Basic ' + Buffer.from(`${config.clientId}:${config.secret}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: config.redirectUri,
        client_id: config.clientId,
        code_verifier: verifier,
      }),
    });
    if (!response.ok) throw new Error('Telegram token exchange failed');
    const tokens = (await response.json()) as { id_token?: unknown };
    if (typeof tokens.id_token !== 'string') throw new Error('Telegram ID token missing');

    const { payload } = await jwtVerify(tokens.id_token, jwks, {
      issuer: ISSUER,
      audience: config.clientId,
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'iat', 'exp'],
      maxTokenAge: '10 minutes',
      clockTolerance: 30,
    });
    if (
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      payload.sub.length > 255 ||
      (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== config.clientId)
    ) {
      throw new Error('Invalid Telegram identity');
    }

    const name =
      typeof payload.name === 'string'
        ? [...payload.name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, 50).join('')
        : '';
    const displayName =
      name.length >= 2 && DISPLAY_NAME_WITHOUT_EMOJI_PATTERN.test(name)
        ? name
        : 'Пользователь Telegram';
    return { subject: payload.sub, displayName };
  }
}
