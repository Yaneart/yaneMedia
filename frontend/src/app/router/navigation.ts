import {
  AnimeIcon,
  AnimeFilledIcon,
  CalendarIcon,
  CalendarFilledIcon,
  FavoriteIcon,
  FavoriteFilledIcon,
  HistoryIcon,
  HistoryFilledIcon,
  HomeIcon,
  HomeFilledIcon,
  MoviesIcon,
  MoviesFilledIcon,
  SearchIcon,
  SearchFilledIcon,
  SeriesIcon,
  SeriesFilledIcon,
  StarIcon,
  type IconProps,
} from '@/shared';
import { KidsNavIcon } from '@/pages/kids/KidsNavIcon';
import type { ComponentType } from 'react';
import { routePaths } from '@/shared/routing/routes';

export type NavigationItem = {
  label: string;
  path: string;
  icon: ComponentType<IconProps>;
  activeIcon: ComponentType<IconProps>;
  labelClassName?: string;
};

export const primaryNavigationItems = [
  {
    label: 'Главная',
    path: routePaths.home,
    icon: HomeIcon,
    activeIcon: HomeFilledIcon,
  },
  {
    label: 'Поиск',
    path: routePaths.search,
    icon: SearchIcon,
    activeIcon: SearchFilledIcon,
  },
  {
    label: 'Фильмы',
    path: routePaths.movies,
    icon: MoviesIcon,
    activeIcon: MoviesFilledIcon,
  },
  {
    label: 'Сериалы',
    path: routePaths.series,
    icon: SeriesIcon,
    activeIcon: SeriesFilledIcon,
  },
  {
    label: 'Аниме',
    path: routePaths.anime,
    icon: AnimeIcon,
    activeIcon: AnimeFilledIcon,
  },
  {
    label: 'Детям',
    path: routePaths.kids,
    icon: KidsNavIcon,
    activeIcon: KidsNavIcon,
    labelClassName: 'kids-nav-label',
  },
  {
    label: 'Новинки',
    path: routePaths.releases,
    icon: StarIcon,
    activeIcon: StarIcon,
  },
  {
    label: 'Расписание',
    path: routePaths.schedule,
    icon: CalendarIcon,
    activeIcon: CalendarFilledIcon,
  },
] satisfies NavigationItem[];

export const mobileNavigationItems = primaryNavigationItems.filter(
  ({ path }) => path !== routePaths.home && path !== routePaths.search,
);

export const secondaryNavigationItems = [
  {
    label: 'Избранное',
    path: routePaths.favorites,
    icon: FavoriteIcon,
    activeIcon: FavoriteFilledIcon,
  },
  {
    label: 'История',
    path: routePaths.history,
    icon: HistoryIcon,
    activeIcon: HistoryFilledIcon,
  },
] satisfies NavigationItem[];
