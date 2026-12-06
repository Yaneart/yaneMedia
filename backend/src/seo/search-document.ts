import type { MediaSummaryDto } from '../media/dto/media-summary.dto';

export const sections = {
  '/': {
    label: 'Главная',
    title: 'yaneMedia — фильмы, сериалы и аниме',
    description:
      'Русскоязычная медиатека yaneMedia: фильмы, сериалы и аниме, подборки редакции, новинки и расписание выхода серий.',
  },
  '/movies': {
    label: 'Фильмы',
    title: 'Фильмы — каталог yaneMedia',
    description:
      'Подборки фильмов с описаниями и рейтингами. Ищите кино по названию, жанру, стране или году выпуска в каталоге yaneMedia.',
  },
  '/series': {
    label: 'Сериалы',
    title: 'Сериалы — каталог yaneMedia',
    description:
      'Каталог сериалов с описаниями и рейтингами. Найдите сериал по названию, жанру, стране или году выпуска.',
  },
  '/anime': {
    label: 'Аниме',
    title: 'Аниме — каталог yaneMedia',
    description:
      'Аниме-сериалы и полнометражное аниме с описаниями. Подборки редакции и поиск по названию, жанру, стране или году выпуска.',
  },
  '/releases': {
    label: 'Новинки',
    title: 'Новинки кино, сериалов и аниме — yaneMedia',
    description:
      'Недавние релизы фильмов, сериалов и аниме, а также предстоящие премьеры в разделе новинок yaneMedia.',
  },
  '/schedule': {
    label: 'Расписание',
    title: 'Расписание выхода серий и аниме — yaneMedia',
    description:
      'Календарь выхода новых эпизодов сериалов и аниме. Узнайте даты ближайших премьер и серий на yaneMedia.',
  },
  '/collections/editorial-picks': {
    label: 'Выбор редакции',
    title: 'Подборки фильмов, сериалов и аниме — выбор редакции yaneMedia',
    description:
      'Фильмы, сериалы и аниме, которые рекомендует редакция yaneMedia. Откройте карточки с описаниями и рейтингами.',
  },
};

export type SearchSection = keyof typeof sections;
export type SearchDocument = {
  heading: string;
  title: string;
  description?: string;
  snippet?: string;
  canonical?: string;
  image?: string;
  structuredData?: object;
  body?: string;
};

const htmlEntities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => htmlEntities[character]);
}

export function mediaPath(slug: string) {
  return '/media/' + encodeURIComponent(slug);
}

export function renderMediaLinks(items: readonly MediaSummaryDto[]) {
  if (!items.length) return '';
  return (
    '<ul>' +
    items
      .map(
        ({ slug, title, year }) =>
          `<li><a href="${escapeHtml(mediaPath(slug))}">${escapeHtml(title)}</a>${year ? ` (${year})` : ''}</li>`,
      )
      .join('') +
    '</ul>'
  );
}

export function renderSearchDocument(template: string, origin: string, page: SearchDocument) {
  const { canonical, description, snippet = description, image, structuredData } = page;
  const title = escapeHtml(page.title);
  const tags = [`<title>${title}</title>`];
  const meta = (attribute: string, name: string, content: string) =>
    `<meta data-route-seo ${attribute}="${name}" content="${escapeHtml(content)}">`;

  if (canonical) {
    tags.push(
      `<link data-route-seo rel="canonical" href="${escapeHtml(canonical)}">`,
      meta('property', 'og:title', page.title),
      meta('property', 'og:type', 'website'),
      meta('property', 'og:url', canonical),
      meta('property', 'og:locale', 'ru_RU'),
      meta('property', 'og:site_name', 'yaneMedia'),
      meta('property', 'og:image', image ?? `${origin}/favicon.png`),
      meta('name', 'twitter:card', image ? 'summary_large_image' : 'summary'),
    );
    if (snippet) {
      tags.push(meta('name', 'description', snippet), meta('property', 'og:description', snippet));
    }
    if (structuredData) {
      const json = JSON.stringify(structuredData).replace(/</g, '\\u003c');
      tags.push(`<script data-route-seo type="application/ld+json">${json}</script>`);
    }
  } else {
    tags.push(meta('name', 'robots', 'noindex, follow'));
  }

  const navigation = Object.entries(sections)
    .map(([path, { label }]) => `<a href="${path}">${label}</a>`)
    .join('');
  const content = `<main class="initial-page"><nav aria-label="Разделы yaneMedia">${navigation}</nav>
    <h1>${escapeHtml(page.heading)}</h1>${description ? `<p>${escapeHtml(description)}</p>` : ''}${page.body ?? ''}</main>`;

  return template
    .replace(/<title>[^<]*<\/title>/, () => tags.join('\n'))
    .replace('<div id="root"></div>', () => `<div id="root">${content}</div>`);
}
