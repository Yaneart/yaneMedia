const { RoomsService } = require('../../src/rooms/rooms.service');
const init = RoomsService.prototype.onModuleInit;
RoomsService.prototype.onModuleInit = function () {
  init.call(this);
  const { friends } = this;
  friends.notices.on('friend', (user, actor, kind) => process.send({ user, actor, kind }));
  friends.accessRevoked.on('pair', (actor, user, kind) => process.send({ user, actor, kind }));
};
