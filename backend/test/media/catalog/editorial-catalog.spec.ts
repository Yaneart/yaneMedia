import {
  editorialCatalog,
  editorialCollectionIds,
  editorialManifest,
  mediaCatalogCollectionDefinitions,
  parseEditorialCatalogManifest,
} from '../../../src/media/catalog/editorial-catalog';
import { resolveMediaRef } from '../../../src/media/media-ref';

describe('editorial catalog', () => {
  it('contains only stable configuration fields and valid unique media refs', () => {
    const mediaRefs = editorialCatalog.map(({ mediaRef }) => mediaRef);

    expect(new Set(mediaRefs).size).toBe(mediaRefs.length);
    expect(mediaRefs).toHaveLength(150);

    for (const entry of editorialCatalog) {
      expect(Object.keys(entry).sort()).toEqual([
        'catalogOrder',
        'collections',
        'mediaRef',
        'type',
      ]);
      expect(resolveMediaRef(entry.mediaRef)).toBeDefined();
      expect(entry.catalogOrder).toBeGreaterThan(0);

      for (const collectionId of entry.collections) {
        expect(editorialCollectionIds).toContain(collectionId);
      }
    }
  });

  it('has fifty distinctly ordered entries for every supported media type', () => {
    for (const type of ['movie', 'series', 'anime'] as const) {
      const entries = editorialCatalog.filter((entry) => entry.type === type);
      const orders = entries.map(({ catalogOrder }) => catalogOrder);

      expect(entries).toHaveLength(50);
      expect(new Set(orders).size).toBe(orders.length);
    }
  });

  it('defines five ten-item collections with no cross-collection duplicates', () => {
    for (const type of ['movie', 'series', 'anime'] as const) {
      const collections = mediaCatalogCollectionDefinitions[type];

      expect(collections).toHaveLength(5);
      expect(collections[0].title).toBe('Выбор редакции');

      for (const collection of collections) {
        expect(collection.mediaRefs).toHaveLength(10);
        expect(new Set(collection.mediaRefs).size).toBe(10);
      }

      for (let leftIndex = 0; leftIndex < collections.length; leftIndex += 1) {
        const leftRefs = new Set(collections[leftIndex].mediaRefs);

        for (let rightIndex = leftIndex + 1; rightIndex < collections.length; rightIndex += 1) {
          const overlap = collections[rightIndex].mediaRefs.filter((mediaRef) =>
            leftRefs.has(mediaRef),
          );

          expect(overlap).toHaveLength(0);
        }
      }
    }
  });

  it('gives editorial anime IDs for both metadata providers', () => {
    const animeEntries = editorialCatalog.filter(({ type }) => type === 'anime');

    for (const entry of animeEntries) {
      const identity = editorialManifest.identities[entry.mediaRef];
      const ids = identity.externalIds;

      expect(ids?.aniList).toBeDefined();
      expect(ids?.shikimori).toBeDefined();
      expect(ids?.myAnimeList).toBeDefined();
      expect(identity.provenance).toBe('editorial-verified');
    }
  });

  it('defines five kids collections of ten distinct movies', () => {
    const collections = editorialManifest.kidsCollections;

    expect(collections).toHaveLength(5);
    for (const { mediaRefs } of collections) expect(mediaRefs).toHaveLength(10);
    expect(new Set(collections.flatMap(({ mediaRefs }) => mediaRefs)).size).toBe(50);
  });

  it('keeps editorial movies and series on shared IMDb references', () => {
    const movieAndSeriesEntries = editorialCatalog.filter(({ type }) => type !== 'anime');

    expect(movieAndSeriesEntries.every(({ mediaRef }) => mediaRef.startsWith('imdb:'))).toBe(true);
  });

  it('keeps exactly ten movies and series in the home featured collection', () => {
    const featuredEntries = editorialCatalog.filter(({ collections }) =>
      (collections as readonly string[]).includes('featured'),
    );

    expect(featuredEntries).toHaveLength(10);
    expect(featuredEntries.every(({ type }) => type === 'movie' || type === 'series')).toBe(true);
  });

  it('accepts provenance-bearing IMDb and Kinopoisk anime identity overrides', () => {
    const input = structuredClone(editorialManifest) as EditorialCatalogManifestInput;
    input.identityOverrides['anilist:199'] = {
      mediaRefs: ['imdb:tt0245429', 'kinopoisk:370'],
      provenance: 'editorial-verified:manual-review',
    };

    expect(parseEditorialCatalogManifest(input).identityOverrides['anilist:199']).toEqual({
      mediaRefs: ['imdb:tt0245429', 'kinopoisk:370'],
      provenance: 'editorial-verified:manual-review',
    });
  });

  it('rejects multiple anime identity overrides for one provider', () => {
    const input = structuredClone(editorialManifest) as EditorialCatalogManifestInput;
    input.identityOverrides['anilist:199'] = {
      mediaRefs: ['imdb:tt0245429', 'imdb:tt9999999'],
      provenance: 'editorial-verified:manual-review',
    };

    expect(() => parseEditorialCatalogManifest(input)).toThrow(
      'contains multiple references for one provider',
    );
  });

  it('rejects a partially invalid manifest instead of exposing partial configuration', () => {
    expect(() =>
      parseEditorialCatalogManifest({
        version: 1,
        source: 'invalid',
        featuredMediaRefs: ['imdb:tt0000001'],
        catalogs: { movie: [], series: [], anime: [] },
        homeCollections: [],
      }),
    ).toThrow('Invalid editorial catalog manifest at $.catalogs.movie');
  });
});

type EditorialCatalogManifestInput = typeof editorialManifest & {
  identityOverrides: Record<string, { mediaRefs: string[]; provenance: string }>;
};
