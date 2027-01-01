// Loaded only by the isolated Nest child. Keep message rendering and OAuth flow.
if (!process.env.TEST_SMTP)
  require('nodemailer').createTransport = () => ({
    async sendMail({ to, subject, text }) {
      if (to === 'tg@example.org' && text.includes('/reset-password#')) {
        process.send({ rejected: true });
        throw Object.assign(new Error('fixture mail rejection'), { responseCode: 550 });
      }
      process.send({ to, subject, text });
    },
  });
const { TelegramLoginService } = require('../../src/auth/telegram-login.service');
if (!process.env.TEST_SMTP)
  TelegramLoginService.prototype.exchange = async function (code, verifier) {
    if (code !== 'fixture' || !verifier) throw Error();
    return { subject: '12345678', displayName: 'Telegram' };
  };

const { FriendsSocket } = require('../../src/friends/friends.socket');
const init = FriendsSocket.prototype.onModuleInit;
FriendsSocket.prototype.onModuleInit = function () {
  if (process.env.TEST_AXUM_SOCKET === '1') return;
  init.call(this);
  // Drive the real heartbeat manually so a timer cannot race the pending pong.
  clearInterval(this.timer);
  this.auth.loggedOut.on('session', (hash) => process.send({ hash }));
  this.voice.on('disconnect', () => process.send({ disconnect: true }));
  process.on('message', (message) => {
    if (message === 'heartbeat') this.heartbeat();
  });
};

if (process.env.TEST_PLAYBACK === '1') {
  const { MediaService } = require('../../src/media/media.service');
  const { TorrentCatalogsService } = require('../../src/torrent/torrent-catalogs.service');
  MediaService.prototype.getSummaryByRef = async (mediaRef) => ({
    summary: { mediaRef, title: 'North', year: 2020 },
  });
  TorrentCatalogsService.prototype.search = async ({ query, kind, offset }) => {
    if (query !== 'North' || kind !== 'movie' || offset !== 0) throw Error('unexpected search');
    const infoHash = 'ab'.repeat(20);
    return {
      degraded: false,
      releases: [
        {
          title: 'North 2020 1080p',
          tracker: 'fixture',
          catalog: 'JacRed',
          size: 1024 ** 3,
          seeders: 2,
          publishedAt: null,
          guid: null,
          infoHash,
          downloadUrl: 'magnet:?xt=urn:btih:' + infoHash,
        },
      ],
    };
  };
}
