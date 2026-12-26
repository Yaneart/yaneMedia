import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

export function loadTurn(host?: string, file?: string) {
  if (!host && !file) return;
  if (!host || !file) throw new Error('TURN_HOST and TURN_CONFIG_FILE must be set together');
  const secret = /^static-auth-secret=([a-f0-9]{64})$/.exec(readFileSync(file, 'utf8').trim())?.[1];
  if (!secret) throw new Error('Invalid TURN secret file');
  return { host, secret };
}

export function turnServer({ host, secret }: { host: string; secret: string }, user: string) {
  // coturn REST credentials. Keep a stable quota key without disclosing account IDs.
  const id = createHmac('sha256', secret).update(user).digest('hex').slice(0, 24);
  const username = Math.floor(Date.now() / 1000) + 6 * 3600 + ':' + id;
  return {
    urls: ['udp', 'tcp'].map((transport) => `turn:${host}:3478?transport=${transport}`),
    username,
    credential: createHmac('sha1', secret).update(username).digest('base64'),
  };
}
