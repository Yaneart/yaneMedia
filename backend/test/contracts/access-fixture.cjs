// Loaded only by the isolated Nest child. Keep message rendering and OAuth flow.
if (!process.env.TEST_SMTP)
  require('nodemailer').createTransport = () => ({
    async sendMail({ to, subject, text }) {
      if (to === 'tg@example.org' && text.includes('/reset-password#')) {
        process.send({ rejected: true });
        throw new Error('fixture mail rejection');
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
