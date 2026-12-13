import { ConfigService } from '@nestjs/config';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { TelegramLoginService } from '../../src/auth/telegram-login.service';

it('exchanges a PKCE code and rejects Telegram tokens with invalid identity claims or signatures', async () => {
  const config = new ConfigService({
    TELEGRAM_CLIENT_ID: '123456',
    TELEGRAM_CLIENT_SECRET: 'test-secret',
    TELEGRAM_REDIRECT_URI: 'https://yanemedia.example/api/v1/auth/telegram/callback',
  });
  const service = new TelegramLoginService(config);
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256' };
  const issuer = 'https://oauth.telegram.org';
  const signedToken = async ({
    aud = '123456',
    iss = issuer,
    exp = '1 hour',
    key = privateKey,
  } = {}) =>
    new SignJWT({ name: 'Telegram user' })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(iss)
      .setAudience(aud)
      .setSubject('999999999999999999')
      .setIssuedAt()
      .setExpirationTime(exp)
      .sign(key);
  let token = await signedToken();
  const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input) === `${issuer}/.well-known/jwks.json`) {
      return Response.json({ keys: [jwk] });
    }
    expect(String(input)).toBe(`${issuer}/token`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Basic ' + Buffer.from('123456:test-secret').toString('base64'),
    );
    expect(new URLSearchParams(String(init?.body)).get('code_verifier')).toBe('test-verifier');
    return Response.json({ id_token: token });
  });

  try {
    await expect(service.exchange('test-code', 'test-verifier')).resolves.toEqual({
      subject: '999999999999999999',
      displayName: 'Telegram user',
    });
    for (const claims of [
      { aud: 'wrong-audience' },
      { iss: 'https://other.example' },
      { exp: '2 minutes ago' },
      { key: otherKey },
    ]) {
      token = await signedToken(claims);
      await expect(service.exchange('test-code', 'test-verifier')).rejects.toThrow();
    }
  } finally {
    fetchMock.mockRestore();
  }
});
