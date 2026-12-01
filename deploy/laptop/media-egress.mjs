import { rmSync } from 'node:fs';
import { createServer, connect } from 'node:net';

const socketPath = '/run/media-egress/happ.sock';
process.umask(0o077);
rmSync(socketPath, { force: true });

createServer((client) => {
  const upstream = connect(10809, '127.0.0.1');
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
  client.pipe(upstream).pipe(client);
}).listen(socketPath);
