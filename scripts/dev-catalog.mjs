import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { Client } from 'pg';
import sharp from 'sharp';
import manifest from './src/media/catalog/editorial-catalog.manifest.json' with { type: 'json' };

const items = [
  ['movie', 'imdb:tt15239678', 'Дюна: Часть вторая', 2024, '#b56436'],
  ['series', 'imdb:tt11280740', 'Разделение', 2022, '#25757a'],
  ['anime', 'anilist:154587', 'Провожающая в последний путь Фрирен', 2023, '#689562'],
  ['movie', 'imdb:tt15398776', 'Оппенгеймер', 2023, '#922e24'],
  ['series', 'imdb:tt7366338', 'Чернобыль', 2019, '#596968'],
  ['anime', 'anilist:16498', 'Атака титанов', 2013, '#755449'],
  ['movie', 'imdb:tt2543164', 'Прибытие', 2016, '#52678c'],
  ['series', 'imdb:tt3581920', 'Одни из нас', 2023, '#82743e'],
];

if (process.env.DATABASE_URL !== 'postgresql://dev:dev@postgres:5432/yanemedia_dev') {
  throw new Error('The sample catalog requires the isolated development database');
}
const db = new Client({ connectionString: process.env.DATABASE_URL });
const insert = async (sql, values) => (await db.query(sql + ' RETURNING id', values)).rows[0].id;

async function artwork(kind, background) {
  const [width, height] = kind === 'poster' ? [640, 960] : [1280, 720];
  const bytes = await sharp({ create: { width, height, channels: 3, background } })
    .composite([{ input: 'assets/yane-logo.png' }])
    .webp()
    .toBuffer();
  const hash = createHash('sha256').update(bytes).digest('hex');
  const key = hash + '.webp';
  const dir = process.env.MEDIA_ASSETS_ROOT + '/' + kind + 's';
  await mkdir(dir, { recursive: true });
  await writeFile(dir + '/' + key, bytes);
  return insert(
    `INSERT INTO media_assets (kind,object_key,mime_type,width,height,byte_size,checksum,source_url)
     VALUES ($1,$2,'image/webp',$3,$4,$5,$6,$7)`,
    [kind, key, width, height, bytes.length, hash, 'https://dev.invalid/' + key],
  );
}

await db.connect();
try {
  await db.query('BEGIN');
  if (!(await db.query("SELECT 1 FROM catalog_revisions WHERE status='published'")).rowCount) {
    const revision = await insert(
      "INSERT INTO catalog_revisions (source,status,published_at) VALUES ('dev','published',now())",
    );
    for (const [type, ref, title, year, color] of items) {
      await db.query(
        `INSERT INTO media_catalog_items
           (revision_id,media_ref,type,title,year,status,poster_asset_id,backdrop_asset_id)
         VALUES ($1,$2,$3,$4,$5,'ready',$6,$7)`,
        [
          revision,
          ref,
          type,
          title,
          year,
          await artwork('poster', color),
          await artwork('backdrop', color),
        ],
      );
    }
    const collections = [
      ['featured', 'Главное', null],
      ['home-editorial-picks', 'Выбор редакции', null],
      ['movie-dev', 'Фильмы', 'movie'],
      ['series-dev', 'Сериалы', 'series'],
      ['anime-dev', 'Аниме', 'anime'],
    ];
    for (const [index, [id, title, type]] of collections.entries()) {
      const collection = await insert(
        `INSERT INTO media_collections (revision_id,stable_id,title,position,scope,type)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [revision, id, title, index + 1, type ? 'catalog' : 'home', type],
      );
      const refs = items.filter(([kind]) => !type || kind === type).map(([, ref]) => ref);
      await db.query(
        `INSERT INTO media_collection_items (revision_id,collection_id,media_ref,position)
         SELECT $1,$2,ref,n FROM unnest($3::text[]) WITH ORDINALITY AS t(ref,n)`,
        [revision, collection, refs],
      );
    }
  }
  for (const [, ref] of items) {
    const aliases = manifest.identities[ref]?.mediaRefs ?? [ref];
    await db.query(
      `INSERT INTO media_catalog_identities (revision_id,media_ref,external_media_ref,provenance)
       SELECT i.revision_id,i.media_ref,unnest($2::text[]),'dev'
       FROM media_catalog_items i JOIN catalog_revisions r ON r.id=i.revision_id
       WHERE r.source='dev' AND r.status='published' AND i.media_ref=$1
       ON CONFLICT DO NOTHING`,
      [ref, aliases],
    );
  }
  await db.query('COMMIT');
} finally {
  await db.end();
}
