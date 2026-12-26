import { createPlayerEpisodeNavigation } from '../src/pages/media/model/playerEpisodeNavigation';

describe('player episode labels', () => {
  it('keeps specials selectable as season zero and checks both IDs', async () => {
    const special = { key: 'special', seasonNumber: 0, episodeNumber: 1, sources: [] };
    const selected: string[] = [];
    const navigation = createPlayerEpisodeNavigation(
      [{ ...special, key: 'pilot', seasonNumber: 1 }, special],
      special,
      false,
      async (episode) => {
        selected.push(episode.key);
      },
    );
    const target = { seasonId: '0', episodeId: 'special' };
    const context = { signal: new AbortController().signal };
    expect(navigation.seasons?.[0]).toMatchObject({ id: '0', label: 'Спецвыпуски' });
    expect(navigation.current).toEqual(target);
    await expect(navigation.select!({ ...target, seasonId: '1' }, context)).rejects.toThrow(
      'Серия недоступна',
    );
    await navigation.select!(target, context);
    expect(selected).toEqual(['special']);
  });

  it('omits duplicate catalog placeholders and retains real titles', () => {
    const navigation = createPlayerEpisodeNavigation(
      [
        { key: '1', episodeNumber: 1, title: ' 1 СЕРИЯ ', sources: [] },
        { key: '2', episodeNumber: 2, title: 'Пилот', sources: [] },
        { key: '3', episodeNumber: 3, sources: [] },
      ],
      undefined,
      true,
      async () => {},
    );
    expect(navigation.episodes?.map(({ label }) => label)).toEqual([
      '1 серия',
      '2 серия · Пилот',
      '3 серия',
    ]);
  });
});
