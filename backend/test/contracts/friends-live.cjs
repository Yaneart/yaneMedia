// In the isolated container both HTTP owners use the same socket and RoomsService.
const { RoomsService } = require('../../src/rooms/rooms.service');
const init = RoomsService.prototype.onModuleInit;
RoomsService.prototype.onModuleInit = function () {
  init.call(this);
  const { friends } = this;
  const { live } = friends;
  friends.notices.on('friend', (user, actor, kind) => process.send({ user, actor, kind }));
  friends.accessRevoked.on('pair', (actor, user, kind) => process.send({ user, actor, kind }));
  require('node:http')
    .createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { op, refresh, notice, revoke, lookup, clear, presence } = JSON.parse(body);
      if (op === 'presence') {
        const result = {};
        for (const { id, online, watching } of lookup) {
          const current = watching ? live.watching(id) : undefined;
          result[id] = {
            online: online ? live.online(id) : undefined,
            watching: current?.title,
            watchId: current?.watchId,
          };
        }
        return res.end(JSON.stringify(result));
      }
      const [id, peer] = refresh;
      if (notice) friends.notices.emit('friend', peer, id, notice);
      if (revoke) friends.accessRevoked.emit('pair', id, peer, revoke);
      if (clear) live.clearWatching(id);
      for (const user of refresh) live.notify(user);
      if (presence) live.presenceChanged(id, true);
      res.end('null');
    })
    .listen(3301, '127.0.0.1');
};
