import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createElement } from 'react';

import type { PublicProfile } from '../src/entities/profile';
import {
  formatProfileJoinedAt,
  getPublicProfileDescription,
  getPublicProfileTabs,
} from '../src/pages/public-profile/model/publicProfilePresentation';
import { formatReviewDate } from '../src/pages/public-profile/model/profileActivityPresentation';

GlobalRegistrator.register({ url: 'http://localhost:5173' });
const { cleanup, render, screen } = await import('@testing-library/react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
mock.module('@/features/favorite', () => ({ useFavorites: () => ({}) }));
const { PublicProfileActivity } =
  await import('../src/pages/public-profile/ui/PublicProfileActivity');
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const profile: PublicProfile = {
  handle: 'artem',
  displayName: 'Артём',
  avatarUrl: null,
  bio: '',
  joinedAt: '2025-02-14T10:00:00.000Z',
  visibility: { ratings: false, favorites: true },
  counts: { reviews: 2, comments: 4, ratings: null, favorites: 3 },
};

describe('public profile presentation', () => {
  test('does not expose a count for a private collection', () => {
    const tabs = getPublicProfileTabs({
      ...profile,
      counts: { ...profile.counts, ratings: 99 },
    });
    expect(Object.fromEntries(tabs.map(({ id, ...tab }) => [id, tab]))).toEqual({
      reviews: { label: 'Рецензии', count: 2, isPrivate: false },
      ratings: { label: 'Оценки', count: null, isPrivate: true },
      favorites: { label: 'Избранное', count: 3, isPrivate: false },
    });
  });

  test.each([true, false])(
    'keeps tab order and selects the initial tab when ratings visibility is %p',
    (ratings) => {
      const client = new QueryClient({
        defaultOptions: {
          queries: {
            initialData: { pages: [], pageParams: [] },
            refetchOnMount: false,
            gcTime: Infinity,
          },
        },
      });
      render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PublicProfileActivity, {
            profile: {
              ...profile,
              visibility: { ...profile.visibility, ratings },
              counts: { ...profile.counts, ratings: 99 },
            },
            viewer: 'guest',
            viewerReady: true,
          }),
        ),
      );
      const tabs = screen.getAllByRole('tab');
      expect(tabs.map((tab) => tab.textContent?.replace(/\s*\d+$/, ''))).toEqual([
        'Оценки',
        'Избранное',
        'Рецензии',
      ]);
      expect(screen.getByRole('tab', { selected: true })).toBe(tabs[ratings ? 0 : 2]);
    },
  );

  test('formats registration month and provides safe metadata fallback', () => {
    expect(formatProfileJoinedAt(profile.joinedAt)).toBe('На yaneMedia с февраля 2025 г.');
    expect(formatProfileJoinedAt('invalid')).toBe('Дата регистрации неизвестна');
    expect(getPublicProfileDescription(profile)).toBe('Публичный профиль Артём на yaneMedia.');
    expect(getPublicProfileDescription({ ...profile, bio: '  Люблю\nкино  ' })).toBe('Люблю кино');
  });

  test('formats review dates without leaking an invalid value into the interface', () => {
    expect(formatReviewDate('2025-02-14T10:00:00.000Z')).toBe('14 февраля 2025 г.');
    expect(formatReviewDate('invalid')).toBe('Дата не указана');
  });
});
