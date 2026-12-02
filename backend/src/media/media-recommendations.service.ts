import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MediaItem } from '@media-engine/core';
import { MediaEgress } from './media-egress';
import type { CanonicalMediaIdentity } from './registry/media-registry.service';

interface TmdbTitle {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string;
  vote_average?: number;
  adult?: boolean;
}

interface ShikimoriTitle {
  id: number;
  name: string;
  russian?: string;
  aired_on?: string;
  image?: { original?: string };
  score?: string;
}

const shikimoriOrigin = 'https://shikimori.io';
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;

@Injectable()
export class MediaRecommendationsService {
  constructor(
    private readonly config: ConfigService,
    private readonly egress: MediaEgress,
  ) {}

  async getRecommendations({ ids, type }: CanonicalMediaIdentity): Promise<MediaItem[]> {
    const signal = AbortSignal.timeout(5_000);
    try {
      return type === 'anime'
        ? await this.getAnime(ids.shikimori, signal)
        : await this.getCinema(type, ids, signal);
    } catch {
      throw new ServiceUnavailableException('Media recommendations are unavailable');
    }
  }

  private async getAnime(id: string | undefined, signal: AbortSignal): Promise<MediaItem[]> {
    if (!id) return [];
    const items = await this.json<ShikimoriTitle[]>(`${shikimoriOrigin}/api/animes/${id}/similar`, {
      signal,
      headers: {
        'User-Agent': this.config.get<string>('MEDIA_ENGINE_SHIKIMORI_USER_AGENT') || 'yaneMedia',
      },
    });
    return items.flatMap((item): MediaItem[] => {
      if (!validId(item.id) || String(item.id) === id || !item.name?.trim()) return [];
      const poster = item.image?.original;
      const score = Number(item.score);
      return [
        {
          id: `shikimori-anime-${item.id}`,
          type: 'anime',
          ids: { shikimori: String(item.id) },
          title: item.russian?.trim() || item.name,
          originalTitle: item.name,
          year: yearFromDate(item.aired_on),
          poster: poster?.startsWith('/system/animes/')
            ? { url: shikimoriOrigin + poster, type: 'poster' }
            : undefined,
          ratings:
            score > 0 && score <= 10 ? [{ source: 'shikimori', value: score, max: 10 }] : undefined,
        },
      ];
    });
  }

  private async getCinema(
    type: 'movie' | 'series',
    ids: CanonicalMediaIdentity['ids'],
    signal: AbortSignal,
  ): Promise<MediaItem[]> {
    const key = this.config.get<string>('TMDB_API_KEY');
    if (!key) return [];

    const path = type === 'movie' ? 'movie' : 'tv';
    const params = new URLSearchParams({ api_key: key, language: 'ru-RU' });
    const tmdb = <T>(endpoint: string, suffix = '') =>
      this.json<T>(`https://api.themoviedb.org/3/${endpoint}?${params}${suffix}`, { signal });

    let id = ids.tmdb;
    if (!id && ids.imdb) {
      const matches = await tmdb<{ movie_results: TmdbTitle[]; tv_results: TmdbTitle[] }>(
        `find/${ids.imdb}`,
        '&external_source=imdb_id',
      );
      const match = (type === 'movie' ? matches.movie_results : matches.tv_results)[0];
      if (match && validId(match.id)) id = String(match.id);
    }
    if (!id) return [];

    const mapItems = ({ results }: { results: TmdbTitle[] }): MediaItem[] =>
      results.flatMap((item): MediaItem[] => {
        const title = (type === 'movie' ? item.title : item.name)?.trim();
        if (!title || !validId(item.id) || String(item.id) === id || item.adult) return [];
        const poster = item.poster_path;
        const score = item.vote_average ?? 0;
        return [
          {
            id: `tmdb-${path}-${item.id}`,
            type,
            ids: { tmdb: String(item.id) },
            title,
            originalTitle: type === 'movie' ? item.original_title : item.original_name,
            year: yearFromDate(type === 'movie' ? item.release_date : item.first_air_date),
            poster: poster?.startsWith('/')
              ? { url: `https://image.tmdb.org/t/p/w500${poster}`, type: 'poster' }
              : undefined,
            ratings:
              score > 0 && score <= 10 ? [{ source: 'tmdb', value: score, max: 10 }] : undefined,
          },
        ];
      });
    const recommended = mapItems(
      await tmdb<{ results: TmdbTitle[] }>(`${path}/${id}/recommendations`),
    );
    return recommended.length
      ? recommended
      : mapItems(await tmdb<{ results: TmdbTitle[] }>(`${path}/${id}/similar`));
  }

  private async json<T>(url: string, init: RequestInit): Promise<T> {
    const response = await this.egress.fetch(url, init);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Recommendation provider unavailable');
    }
    return response.json() as Promise<T>;
  }
}

function yearFromDate(date?: string): number | undefined {
  return Number(date?.slice(0, 4)) || undefined;
}
