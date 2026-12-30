// Isolated B07 fixture. Nest still owns logout, invitations and Voice until B09.
const { WebSocketServer, WebSocket } = require('ws');
const { RoomsService } = require('../../src/rooms/rooms.service');
const init = RoomsService.prototype.onModuleInit;
RoomsService.prototype.onModuleInit = function () {
  init.call(this);
  const { friends } = this;
  const { live } = friends;
  friends.notices.on('friend', (user, actor, kind) => process.send({ user, actor, kind }));
  friends.accessRevoked.on('pair', (actor, user, kind) => process.send({ user, actor, kind }));
  if (process.env.TEST_AXUM_SOCKET !== '1') return;
  const server = require('node:http').createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { refresh, notice, revoke, clear } = JSON.parse(body);
    const [id, peer] = refresh;
    if (notice) friends.notices.emit('friend', peer, id, notice);
    if (revoke) friends.accessRevoked.emit('pair', id, peer, revoke);
    if (clear) live.clearWatching(id);
    for (const user of refresh) live.notify(user);
    res.end('null');
  });
  const bridge = new WebSocketServer({ server });
  live.auth.loggedOut.on('session', (hash) => {
    for (const ws of bridge.clients)
      if (ws.readyState === WebSocket.OPEN) ws.send('logout:' + hash);
  });
  process.on('message', (message) => {
    if (message !== 'heartbeat') return;
    for (const ws of bridge.clients)
      if (!ws.detached && ws.readyState === WebSocket.OPEN) return ws.send('heartbeat');
  });
  bridge.on('connection', (socket, req) => {
    const id = req.url.slice(1);
    const peer = { socket };
    const peers = live.peers.get(id) ?? new Set();
    peers.add(peer);
    live.peers.set(id, peers);
    function disconnect() {
      if (!peers.delete(peer)) return;
      socket.detached = true;
      if (!peers.size) live.peers.delete(id);
      live.voice.emit('disconnect', socket);
    }
    socket.on('error', () => socket.terminate());
    socket.on('close', disconnect);
    socket.on('message', (data) => {
      if (data.toString() === 'disconnect') {
        disconnect();
        return socket.send('disconnected');
      }
      const { watching, voice } = JSON.parse(data);
      if (voice !== undefined) live.voice.emit('message', id, socket, voice);
      else {
        peer.watching = watching;
        peers.delete(peer);
        peers.add(peer);
      }
    });
  });
  server.listen(3301, '127.0.0.1');
};
