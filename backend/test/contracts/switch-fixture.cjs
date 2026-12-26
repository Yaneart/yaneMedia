// Loaded only by nest.cjs in the isolated test process.
const { readdirSync } = require('node:fs');
const { MediaCatalogService } = require('../../src/media/catalog/media-catalog.service');
const { MediaService } = require('../../src/media/media.service');
const { SessionGuard } = require('../../src/auth/guards/session.guard');
const { FriendsSocket } = require('../../src/friends/friends.socket');

function artwork(kind, width, height) {
  const key = readdirSync('/fixture/media/' + kind + 's').find(
    (name) => name.endsWith('.jpg') && name !== process.env.CARD_KEY,
  );
  return { url: '/api/v1/media/assets/' + kind + '/' + key, width, height };
}
const item = {
  mediaRef: 'work_00000000-0000-4000-8000-000000000001',
  title: 'Pilot',
  slug: 'pilot',
  type: 'movie',
  genres: [],
  poster: artwork('poster', 2, 3),
  backdrop: artwork('backdrop', 4, 3),
};
const card = {
  ...item,
  title: 'Card',
  slug: 'card',
  mediaRef: item.mediaRef.slice(0, -1) + '2',
  poster: { url: '/api/v1/media/assets/poster/' + process.env.CARD_KEY, width: 720, height: 1080 },
};
MediaCatalogService.prototype.getHomeCollections = async () => [
  { id: 'featured', title: 'Featured', items: [item] },
  { id: 'pilot', title: 'Pilot', items: [item, card] },
];
SessionGuard.prototype.findUser = async (token) =>
  token === 'x'.repeat(43) ? { id: 'pilot' } : undefined;
FriendsSocket.prototype.presenceChanged = () => {};
MediaService.prototype.getAvailabilityProgressivelyByRef = async () =>
  (async function* () {
    yield { step: 1 };
    await new Promise((resolve) => setTimeout(resolve, 100));
    yield { step: 2 };
  })();
