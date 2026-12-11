import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { editorialManifest } from '../catalog/editorial-catalog';
import {
  MediaCatalogService,
  type PublishedHomeCollection,
} from '../catalog/media-catalog.service';
import type { MediaSummaryDto } from '../dto/media-summary.dto';
import { selectHourlyFeatured } from '../home/home-featured-rotation';
import { MediaEgress } from '../media-egress';
import { MediaRegistryService } from '../registry/media-registry.service';

type TmdbKind = 'movie' | 'tv';
export interface KidsFeedDto {
  featured: MediaSummaryDto;
  featuredExpiresAt: string;
  collections: PublishedHomeCollection[];
}
type TmdbTitle = {
  id: number;
  adult?: boolean;
  original_language?: string;
  genre_ids?: number[];
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string;
  vote_average?: number;
};
type TmdbAge = {
  external_ids?: { imdb_id?: string };
  release_dates?: { results: { iso_3166_1: string; release_dates: { certification: string }[] }[] };
  content_ratings?: { results: { iso_3166_1: string; rating: string }[] };
};

const approvedMovies = new Set(
  editorialManifest.kidsCollections.flatMap(({ mediaRefs }) => mediaRefs),
);
const localRatings = new Set(['0+', '6+', '12+']);
const fallbackRatings = new Set(['G', 'PG', 'TV-Y', 'TV-Y7', 'TV-Y7-FV', 'TV-G', 'TV-PG']);
const maxCandidatesPerType = 10;

export function isKidsCertification(russian: string[], american: string[]): boolean {
  const usable = (values: string[]) =>
    values.map((value) => value.trim().toUpperCase()).filter(Boolean);
  const local = usable(russian);
  const ratings = local.length > 0 ? local : usable(american);
  const allowed = local.length > 0 ? localRatings : fallbackRatings;
  return ratings.length > 0 && ratings.every((rating) => allowed.has(rating));
}

function isAnimation(item: TmdbTitle): boolean {
  return (
    Number.isSafeInteger(item.id) &&
    item.id > 0 &&
    item.genre_ids?.includes(16) === true &&
    item.adult === false &&
    item.original_language !== 'ja'
  );
}

@Injectable()
export class KidsService {
  private readonly ageCache = new Map<string, { expiresAt: number; data: Promise<TmdbAge> }>();

  constructor(
    private readonly catalog: MediaCatalogService,
    private readonly registry: MediaRegistryService,
    private readonly config: ConfigService,
    private readonly egress: MediaEgress,
  ) {}

  async getCollections(timestamp = Date.now()): Promise<KidsFeedDto> {
    const collections = await this.catalog.getHomeCollections(true);
    const artworkByRow = collections.map(({ items }) => items.filter((item) => item.backdrop));
    const candidates = [
      ...artworkByRow.flatMap((items) => items.slice(0, 2)),
      ...artworkByRow.flat(),
    ];
    const featuredMovies = [
      ...new Map(candidates.map((item) => [item.mediaRef, item])).values(),
    ].slice(0, 10);
    if (featuredMovies.length === 0) {
      throw new ServiceUnavailableException('Kids collections are unavailable');
    }
    return { ...selectHourlyFeatured(featuredMovies, timestamp), collections };
  }

  async search(title: string): Promise<MediaSummaryDto[]> {
    const types = ['movie', 'tv'] as const;
    const batches = await Promise.allSettled(
      types.map(async (kind) => {
        const { results } = await this.tmdb<{ results: TmdbTitle[] }>(`search/${kind}`, {
          query: title,
          include_adult: 'false',
        });
        return results.filter(isAnimation).slice(0, maxCandidatesPerType);
      }),
    );
    const candidates = await Promise.allSettled(
      batches.flatMap((batch, index) =>
        batch.status === 'fulfilled'
          ? batch.value.map((item) => this.searchResult(types[index], item))
          : [],
      ),
    );
    const items = new Map<string, MediaSummaryDto>();
    for (const candidate of candidates) {
      if (candidate.status === 'fulfilled' && candidate.value) {
        items.set(candidate.value.mediaRef, candidate.value);
      }
    }
    if (
      items.size === 0 &&
      [...batches, ...candidates].some(({ status }) => status === 'rejected')
    ) {
      throw new ServiceUnavailableException('Kids search is unavailable');
    }
    return [...items.values()];
  }

  async assertAvailable(locator: string): Promise<void> {
    const identity = await this.registry.resolve(locator);
    const imdb = identity?.ids.imdb;
    if (!identity || !imdb || !/^tt\d{7,12}$/.test(imdb) || identity.type === 'anime') {
      throw new NotFoundException('Kids title not found');
    }
    if (identity.type === 'movie' && approvedMovies.has(`imdb:${imdb}`)) return;
    const kind = identity.type === 'movie' ? 'movie' : 'tv';
    const { movie_results, tv_results } = await this.tmdb<{
      movie_results: TmdbTitle[];
      tv_results: TmdbTitle[];
    }>(`find/${imdb}`, { external_source: 'imdb_id' });
    const item = (kind === 'movie' ? movie_results : tv_results).find(isAnimation);
    if (item && (await this.eligibleImdb(kind, item.id)) === imdb) return;
    throw new NotFoundException('Kids title not found');
  }

  private async searchResult(
    kind: TmdbKind,
    item: TmdbTitle,
  ): Promise<MediaSummaryDto | undefined> {
    const title = (item.title ?? item.name)?.trim();
    if (!title) return undefined;
    const imdb = await this.eligibleImdb(kind, item.id);
    if (!imdb) return undefined;
    const type = kind === 'movie' ? 'movie' : 'series';
    const year = Number((item.release_date ?? item.first_air_date)?.slice(0, 4)) || undefined;
    const originalTitle = item.original_title ?? item.original_name;
    const { mediaRef, slug } = await this.registry.resolveOrCreate({
      type,
      ids: { imdb },
      title,
      originalTitle,
      year,
    });
    return {
      mediaRef,
      slug,
      type,
      title,
      originalTitle,
      year,
      genres: ['Animation'],
      poster: item.poster_path
        ? { url: `https://image.tmdb.org/t/p/w500${item.poster_path}` }
        : undefined,
      rating: item.vote_average
        ? { value: Math.round(item.vote_average * 10) / 10, scale: 10 }
        : undefined,
    };
  }

  private async eligibleImdb(kind: TmdbKind, id: number) {
    const data = await this.ageData(kind, id);
    const imdb = data.external_ids?.imdb_id;
    if (!imdb || !/^tt\d{7,12}$/.test(imdb)) return undefined;
    if (kind === 'movie' && approvedMovies.has(`imdb:${imdb}`)) return imdb;
    const ratings = (country: string) =>
      kind === 'movie'
        ? (data.release_dates?.results ?? [])
            .filter((entry) => entry.iso_3166_1 === country)
            .flatMap(({ release_dates }) => release_dates.map(({ certification }) => certification))
        : (data.content_ratings?.results ?? [])
            .filter((entry) => entry.iso_3166_1 === country)
            .map(({ rating }) => rating);
    return isKidsCertification(ratings('RU'), ratings('US')) ? imdb : undefined;
  }

  private ageData(kind: TmdbKind, id: number) {
    const key = `${kind}/${id}`;
    const cached = this.ageCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    this.ageCache.delete(key);
    if (this.ageCache.size >= 500) {
      const oldest = this.ageCache.keys().next();
      if (!oldest.done) this.ageCache.delete(oldest.value);
    }
    const data = this.tmdb<TmdbAge>(key, {
      append_to_response:
        kind === 'movie' ? 'external_ids,release_dates' : 'external_ids,content_ratings',
    }).catch((error: unknown) => {
      if (this.ageCache.get(key)?.data === data) this.ageCache.delete(key);
      throw error;
    });
    this.ageCache.set(key, { expiresAt: Date.now() + 15 * 60_000, data });
    return data;
  }

  private async tmdb<T>(path: string, params: Record<string, string>): Promise<T> {
    const key = this.config.get<string>('TMDB_API_KEY');
    if (!key) throw new ServiceUnavailableException('Kids search is unavailable');
    const query = new URLSearchParams({ ...params, api_key: key, language: 'ru-RU' });
    try {
      const response = await this.egress.fetch(`https://api.themoviedb.org/3/${path}?${query}`, {
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) return (await response.json()) as T;
      await response.body?.cancel();
    } catch {
      // Keep provider URLs and credentials out of the public error.
    }
    throw new ServiceUnavailableException('Kids search is unavailable');
  }
}
