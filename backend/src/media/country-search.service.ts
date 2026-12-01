import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MediaItem, Rating, SearchQuery } from '@media-engine/core';
import { MediaEgress } from './media-egress';

type CountrySearch = Pick<
  SearchQuery,
  'title' | 'genre' | 'year' | 'minimumRating' | 'offset' | 'limit'
> & {
  country: string;
  type: MediaItem['type'];
};

interface TmdbTitle {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string;
  poster_path?: string;
  backdrop_path?: string;
  vote_average?: number;
  genre_ids?: number[];
  origin_country?: string[];
}

interface TmdbDetails {
  origin_country?: string[];
  production_countries?: { iso_3166_1: string }[];
  keywords?: { keywords?: { id: number }[]; results?: { id: number }[] };
}

interface AniListTitle {
  id: number;
  idMal?: number;
  countryOfOrigin: string;
  title: { romaji?: string; english?: string; native?: string };
  startDate?: { year?: number };
  averageScore?: number;
  genres?: string[];
  coverImage?: { large?: string };
  bannerImage?: string;
}

interface ShikimoriTitle {
  id: string;
  malId: string;
  russian?: string;
}

type Page<T> = { items: T[]; hasMore: boolean };

const movieGenres: Record<string, number> = {
  Adventure: 12,
  Fantasy: 14,
  Animation: 16,
  Drama: 18,
  Horror: 27,
  Action: 28,
  Comedy: 35,
  History: 36,
  Western: 37,
  Thriller: 53,
  Crime: 80,
  Documentary: 99,
  'Sci-Fi': 878,
  Mystery: 9648,
  Romance: 10749,
  Family: 10751,
  War: 10752,
};
const seriesGenres: Record<string, number> = {
  Animation: 16,
  Drama: 18,
  Comedy: 35,
  Western: 37,
  Crime: 80,
  Documentary: 99,
  Mystery: 9648,
  Family: 10751,
  Action: 10759,
  Adventure: 10759,
  Fantasy: 10765,
  'Sci-Fi': 10765,
  'Reality-TV': 10764,
  'Talk-Show': 10767,
  War: 10768,
};
// TMDB has no matching native genre for these catalog choices.
const genreKeywords: Record<string, number> = {
  Biography: 5565,
  'Game-Show': 4325,
  History: 282633,
  Horror: 315058,
  Romance: 9840,
  Sport: 6075,
  Thriller: 316362,
};

const SEARCH_WINDOW = 250;
const SHIKIMORI_PAGE_SIZE = 50;
const ANILIST_FIELDS = `
  id idMal countryOfOrigin title { romaji english native } startDate { year } averageScore
  genres coverImage { large } bannerImage
`;

@Injectable()
export class CountrySearchService {
  constructor(
    private readonly config: ConfigService,
    private readonly egress: MediaEgress,
  ) {}

  async search(filters: CountrySearch): Promise<MediaItem[]> {
    const offset = filters.offset ?? 0;
    const end = Math.min(offset + (filters.limit ?? 50), SEARCH_WINDOW);
    if (end <= offset) return [];

    try {
      if (filters.type === 'anime') {
        if (filters.title && /\p{Script=Cyrillic}/u.test(filters.title)) {
          return await this.searchRussianAnime(filters, offset, end);
        }
        const pageSize = 50;
        const anime = await this.collect(offset, end, pageSize, (page) =>
          this.anilist(filters, page, pageSize),
        );
        const localized = await this.shikimori({
          ids: anime.flatMap(({ idMal }) => (idMal ? [idMal] : [])),
        }).catch((): ShikimoriTitle[] => []);
        const byMal = new Map(localized.map((item) => [Number(item.malId), item] as const));
        return anime.map((item) => toAnime(item, byMal.get(item.idMal ?? 0)));
      }

      return await this.searchTmdb(filters, offset, end);
    } catch {
      throw new ServiceUnavailableException('Country search is unavailable');
    }
  }

  // Title searches filter upstream pages before applying the public offset.
  private async collect<T>(
    offset: number,
    end: number,
    pageSize: number,
    load: (page: number) => Promise<Page<T>>,
    filterItems?: (items: T[]) => Promise<T[]>,
  ) {
    const startPage = filterItems ? 1 : Math.floor(offset / pageSize) + 1;
    const skipped = (startPage - 1) * pageSize;
    const items: T[] = [];
    for (
      let page = startPage;
      (page - 1) * pageSize < SEARCH_WINDOW && items.length < end - skipped;
      page++
    ) {
      const response = await load(page);
      items.push(...(filterItems ? await filterItems(response.items) : response.items));
      if (!response.hasMore) break;
    }
    return items.slice(offset - skipped, end - skipped);
  }

  private async searchTmdb(
    filters: CountrySearch,
    offset: number,
    end: number,
  ): Promise<MediaItem[]> {
    const movie = filters.type === 'movie';
    const path = movie ? 'movie' : 'tv';
    const genres = movie ? movieGenres : seriesGenres;
    const genre = filters.genre;
    const genreId = genre && Object.hasOwn(genres, genre) ? genres[genre] : undefined;
    const keywordId =
      genre && genreId === undefined && Object.hasOwn(genreKeywords, genre)
        ? genreKeywords[genre]
        : undefined;
    if (genre && genreId === undefined && keywordId === undefined) return [];
    const params = new URLSearchParams({ include_adult: 'false' });
    if (filters.year !== undefined) {
      params.set(movie ? 'primary_release_year' : 'first_air_date_year', String(filters.year));
    }
    if (filters.title) {
      params.set('query', filters.title);
    } else {
      params.set('with_origin_country', filters.country);
      params.set('sort_by', 'popularity.desc');
      if (genreId !== undefined) params.set('with_genres', String(genreId));
      if (keywordId !== undefined) params.set('with_keywords', String(keywordId));
      if (filters.minimumRating !== undefined) {
        params.set('vote_average.gte', String(filters.minimumRating));
      }
    }
    const records = await this.collect(
      offset,
      end,
      20,
      async (page) => {
        params.set('page', String(page));
        const result = await this.tmdb<{ results: TmdbTitle[]; total_pages: number }>(
          `${filters.title ? 'search' : 'discover'}/${path}`,
          params,
        );
        return { items: result.results, hasMore: page < result.total_pages };
      },
      filters.title
        ? async (items) => {
            const candidates = items.filter(
              (item) =>
                (genreId === undefined || item.genre_ids?.includes(genreId)) &&
                (filters.minimumRating === undefined ||
                  (item.vote_average ?? 0) >= filters.minimumRating) &&
                (!item.origin_country?.length || item.origin_country.includes(filters.country)),
            );
            const matches = await Promise.all(
              candidates.map(async (item) => {
                if (item.origin_country?.length && keywordId === undefined) return item;
                const details = await this.tmdb<TmdbDetails>(
                  `${path}/${item.id}`,
                  new URLSearchParams(
                    keywordId === undefined ? {} : { append_to_response: 'keywords' },
                  ),
                );
                const countries = item.origin_country?.length
                  ? item.origin_country
                  : details.origin_country;
                const origins = countries?.length
                  ? countries
                  : details.production_countries?.map(({ iso_3166_1 }) => iso_3166_1);
                const keywords = details.keywords?.keywords ?? details.keywords?.results;
                return origins?.includes(filters.country) &&
                  (keywordId === undefined || keywords?.some(({ id }) => id === keywordId))
                  ? item
                  : undefined;
              }),
            );
            return matches.filter((item): item is TmdbTitle => item !== undefined);
          }
        : undefined,
    );

    return records.flatMap((record) => {
      const title = movie ? record.title : record.name;
      if (!title || !record.id) return [];
      const year =
        Number((movie ? record.release_date : record.first_air_date)?.slice(0, 4)) || undefined;
      const names = new Set(
        Object.entries(genres).flatMap(([name, id]) =>
          record.genre_ids?.includes(id) ? [name] : [],
        ),
      );
      if (genre) names.add(genre);
      return [
        {
          id: `tmdb-${path}-${record.id}`,
          type: movie ? 'movie' : 'series',
          title,
          originalTitle: movie ? record.original_title : record.original_name,
          year,
          description: record.overview,
          ids: { tmdb: String(record.id) },
          poster: image(tmdbImage(record.poster_path), 'poster', 'tmdb'),
          backdrop: image(tmdbImage(record.backdrop_path), 'backdrop', 'tmdb'),
          genres: [...names].map((name) => ({ name, source: 'tmdb' })),
          ratings: rating(record.vote_average, 10, 'tmdb'),
        },
      ];
    });
  }

  private async searchRussianAnime(
    filters: CountrySearch,
    offset: number,
    end: number,
  ): Promise<MediaItem[]> {
    const matches = new Map<number, AniListTitle>();
    const localized = await this.collect(
      offset,
      end,
      SHIKIMORI_PAGE_SIZE,
      async (page) => {
        const items = await this.shikimori({ search: filters.title, page });
        return { items, hasMore: items.length === SHIKIMORI_PAGE_SIZE };
      },
      async (items) => {
        const ids = items
          .map(({ malId }) => Number(malId))
          .filter((id) => Number.isSafeInteger(id) && id > 0);
        if (ids.length === 0) return [];
        const page = await this.anilist(
          { ...filters, title: undefined },
          1,
          SHIKIMORI_PAGE_SIZE,
          ids,
        );
        for (const item of page.items) {
          if (item.idMal) matches.set(item.idMal, item);
        }
        return items.filter(({ malId }) => matches.has(Number(malId)));
      },
    );
    return localized.map((item) => toAnime(matches.get(Number(item.malId))!, item));
  }

  private async anilist(
    filters: CountrySearch,
    page: number,
    size: number,
    ids?: number[],
  ): Promise<Page<AniListTitle>> {
    const data = await this.graphql<{
      Page: { pageInfo: { hasNextPage: boolean }; media: AniListTitle[] };
    }>(
      'https://graphql.anilist.co',
      `query ($page: Int!, $size: Int!, $country: CountryCode!, $search: String, $year: String, $genre: String, $score: Int, $ids: [Int]) {
        Page(page: $page, perPage: $size) {
          pageInfo { hasNextPage }
          media(type: ANIME, countryOfOrigin: $country, search: $search, startDate_like: $year,
            genre: $genre, averageScore_greater: $score, idMal_in: $ids, isAdult: false,
            sort: ${filters.title ? '[SEARCH_MATCH, POPULARITY_DESC]' : '[POPULARITY_DESC, ID]'}) {
            ${ANILIST_FIELDS}
          }
        }
      }`,
      {
        page,
        size,
        country: filters.country,
        search: filters.title,
        ids,
        year: filters.year === undefined ? undefined : `${filters.year}%`,
        genre: filters.genre,
        score:
          filters.minimumRating === undefined
            ? undefined
            : Math.ceil(filters.minimumRating * 10) - 1,
      },
    );
    return {
      items: data.Page.media.filter(({ countryOfOrigin }) => countryOfOrigin === filters.country),
      hasMore: data.Page.pageInfo.hasNextPage,
    };
  }

  private async shikimori({
    search,
    page,
    ids,
  }: {
    search?: string;
    page?: number;
    ids?: number[];
  }) {
    if (!search && !ids?.length) return [];
    const data = await this.graphql<{ animes: ShikimoriTitle[] }>(
      'https://shikimori.io/api/graphql',
      `query ($search: String, $page: Int, $ids: String, $limit: Int!) {
        animes(search: $search, page: $page, ids: $ids, limit: $limit, censored: true) { id malId russian }
      }`,
      { search, page, ids: ids?.join(','), limit: SHIKIMORI_PAGE_SIZE },
      this.config.get<string>('MEDIA_ENGINE_SHIKIMORI_USER_AGENT') || 'yaneMedia',
    );
    return data.animes;
  }

  private tmdb<T>(path: string, params: URLSearchParams) {
    const key = this.config.get<string>('TMDB_API_KEY');
    if (!key) throw new Error('TMDB is unavailable');
    params.set('api_key', key);
    params.set('language', 'ru-RU');
    return this.json<T>(`https://api.themoviedb.org/3/${path}?${params}`);
  }

  private async graphql<T>(url: string, query: string, variables: object, userAgent = 'yaneMedia') {
    const result = await this.json<{ data?: T; errors?: unknown[] }>(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': userAgent },
      body: JSON.stringify({ query, variables }),
    });
    if (!result.data || result.errors?.length) throw new Error('GraphQL search failed');
    return result.data;
  }

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await this.egress.fetch(url, { ...init, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Search provider unavailable');
    }
    return response.json() as Promise<T>;
  }
}

function toAnime(item: AniListTitle, localized?: ShikimoriTitle): MediaItem {
  const originalTitle = item.title.romaji || item.title.english || item.title.native;
  return {
    id: `anilist-anime-${item.id}`,
    type: 'anime',
    title: localized?.russian?.trim() || originalTitle || String(item.id),
    originalTitle,
    year: item.startDate?.year ?? undefined,
    ids: {
      aniList: String(item.id),
      myAnimeList: item.idMal ? String(item.idMal) : undefined,
      shikimori: localized?.id,
    },
    poster: image(item.coverImage?.large, 'poster', 'anilist'),
    backdrop: image(item.bannerImage, 'backdrop', 'anilist'),
    genres: item.genres?.map((name) => ({ name, source: 'anilist' })),
    ratings: rating(item.averageScore, 100, 'aniList'),
  };
}

function tmdbImage(path?: string) {
  return path?.startsWith('/') ? `https://image.tmdb.org/t/p/original${path}` : undefined;
}

function image(url: string | undefined, type: 'poster' | 'backdrop', source: string) {
  return url ? { url, type, source } : undefined;
}

function rating(value: number | undefined, max: number, source: Rating['source']) {
  return value && value > 0 ? [{ value, max, source }] : undefined;
}
