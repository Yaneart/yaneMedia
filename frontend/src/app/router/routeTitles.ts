import { routePaths } from '@/shared/routing/routes';

const documentTitles: Record<string, string> = {
  [routePaths.home]: 'Главная',
  [routePaths.kids]: 'Мультфильмы для детей',
  [routePaths.search]: 'Поиск',
  [routePaths.movies]: 'Фильмы',
  [routePaths.series]: 'Сериалы',
  [routePaths.anime]: 'Аниме',
  [routePaths.releases]: 'Новинки',
  [routePaths.schedule]: 'Расписание',
  [routePaths.editorialPicks]: 'Выбор редакции',
  [routePaths.favorites]: 'Избранное',
  [routePaths.history]: 'История',
  [routePaths.profile]: 'Профиль',
  [routePaths.friends]: 'Друзья',
  [routePaths.admin]: 'Админка',
  [routePaths.login]: 'Вход',
  [routePaths.register]: 'Регистрация',
  [routePaths.verifyEmail]: 'Подтверждение почты',
  [routePaths.forgotPassword]: 'Восстановление пароля',
  [routePaths.resetPassword]: 'Новый пароль',
};

export function getDocumentTitle(pathname: string) {
  const normalizedPathname = pathname.replace(/\/+$/, '') || routePaths.home;
  if (normalizedPathname.startsWith('/profile/watchlist/')) return 'Посмотреть вместе — yaneMedia';
  const pageTitle = normalizedPathname.startsWith('/media/')
    ? 'Произведение'
    : normalizedPathname.startsWith('/u/')
      ? 'Публичный профиль'
      : normalizedPathname.startsWith('/reviews/')
        ? 'Рецензия'
        : (documentTitles[normalizedPathname] ?? 'Страница не найдена');

  return `${pageTitle} — yaneMedia`;
}
