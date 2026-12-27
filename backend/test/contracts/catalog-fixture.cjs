const { createHash } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const sharp = require('sharp');
const { drizzle } = require('drizzle-orm/node-postgres');
const {
  EditorialCatalogRepository,
} = require('../../src/media/catalog/editorial-catalog.repository');
const { mediaAssets } = require('../../src/media/catalog/editorial-catalog.schema');

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const root = '/fixture/originals';
async function seed(client, fullStaging = false) {
  const db = drizzle(client);
  const repo = new EditorialCatalogRepository({ db });
  async function asset(kind, width, height, background) {
    const bytes = await sharp({ create: { width, height, channels: 3, background } })
      .png()
      .toBuffer();
    const checksum = hash(bytes);
    const objectKey = checksum + '.png';
    mkdirSync(root + '/' + kind + 's', { recursive: true });
    writeFileSync(root + '/' + kind + 's/' + objectKey, bytes);
    const [row] = await db
      .insert(mediaAssets)
      .values({
        kind,
        width,
        height,
        checksum,
        objectKey,
        mimeType: 'image/png',
        byteSize: bytes.length,
        sourceUrl: 'https://fixture.invalid/' + objectKey,
      })
      .returning();
    return row;
  }
  const poster = await asset('poster', 600, 900, '#ac4628');
  const backdrop = await asset('backdrop', 1600, 900, '#3470ad');
  const items = ['movie', 'movie', 'series', 'anime'].map((type, i) => ({
    type,
    mediaRef: 'imdb:tt000000' + (i + 1),
    title: ['North', 'South', 'East', 'West'][i],
    year: 2020 + i,
    genres: ['Drama'],
    posterAssetId: poster.id,
    backdropAssetId: backdrop.id,
    status: 'ready',
    active: true,
  }));
  const alias = 'kinopoisk:2000001';
  // The published identities join two previously independent links on the first read.
  for (const [i, item] of [
    ...items,
    { type: 'movie', mediaRef: alias, title: 'Legacy' },
  ].entries()) {
    const ref = 'work_00000000-0000-4000-8000-00000000000' + (i + 1);
    await client.query('insert into media_works(media_ref,type,slug) values ($1,$2,$3)', [
      ref,
      item.type,
      item.title.toLowerCase(),
    ]);
    await client.query(
      'insert into media_work_aliases(namespace,value,media_ref) values ($1,$2,$3)',
      [...item.mediaRef.split(':'), ref],
    );
  }
  for (const source of ['published', 'staging']) {
    const revision = await repo.createStagingRevision(source);
    const staging = source === 'staging';
    if (staging && !fullStaging) {
      await repo.upsertStagingItems(revision, [{ ...items[0], title: 'Hidden' }]);
      break;
    }
    const cover = staging ? await asset('poster', 600, 900, '#084077') : poster;
    await repo.upsertStagingItems(
      revision,
      staging
        ? items.map((item) => ({ ...item, title: 'New ' + item.title, posterAssetId: cover.id }))
        : items,
    );
    const north = staging ? [alias, 'anilist:991'] : [alias];
    await repo.replaceStagingIdentities(
      revision,
      items.map(({ mediaRef }, i) => ({
        mediaRef,
        identities: (i ? [mediaRef] : [mediaRef, ...north]).map((mediaRef) => ({
          mediaRef,
          provenance: 'fixture',
        })),
      })),
    );
    for (const [position, [stableId, type, indices]] of [
      ['movie-editorial-picks', 'movie', [1, 0]],
      ['series-editorial-picks', 'series', [2]],
      ['anime-editorial-picks', 'anime', [3]],
      ['featured', null, [0, 1]],
      ['home-editorial-picks', null, [2, 0]],
    ].entries()) {
      await repo.upsertStagingCollection(
        revision,
        {
          stableId,
          type,
          scope: type ? 'catalog' : 'home',
          position: position + 1,
          title: stableId,
          active: true,
        },
        (staging ? indices.reverse() : indices)
          .map((i, position) => ({ mediaRef: items[i].mediaRef, position: position + 1 }))
          .reverse(),
      );
    }
    if (source === 'published') await repo.publishRevision(revision);
  }
  return { poster: poster.objectKey, backdrop: backdrop.objectKey };
}
module.exports = { seed, hash, root };
