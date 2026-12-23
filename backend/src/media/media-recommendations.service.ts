import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MediaItem } from '@media-engine/core';
import { MediaEgress } from './media-egress';
import type { CanonicalMediaIdentity } from './registry/media-registry.service';

const shikimoriOrigin = 'https://shikimori.io';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function titles(payload: unknown, field?: string) {
  const list = field ? isRecord(payload) && payload[field] : payload;
  if (!Array.isArray(list)) {
    throw new Error('Invalid recommendation response');
  }
  return list.filter(
    (item: unknown): item is Record<string, unknown> & { id: number } =>
      isRecord(item) && typeof item.id === 'number' && Number.isSafeInteger(item.id) && item.id > 0,
  );
}

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function validScore(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && value <= 10;
}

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
    const items = await this.json(`${shikimoriOrigin}/api/animes/${id}/similar`, {
      signal,
      headers: {
        'User-Agent': this.config.get<string>('MEDIA_ENGINE_SHIKIMORI_USER_AGENT') || 'yaneMedia',
      },
    });
    return titles(items).flatMap((item): MediaItem[] => {
      const name = text(item.name);
      if (String(item.id) === id || !name) return [];
      const poster = isRecord(item.image) ? text(item.image.original) : undefined;
      const rawScore = text(item.score);
      const score = rawScore && /^\d+(?:\.\d+)?$/.test(rawScore) ? Number(rawScore) : item.score;
      return [
        {
          id: `shikimori-anime-${item.id}`,
          type: 'anime',
          ids: { shikimori: String(item.id) },
          title: text(item.russian) ?? name,
          originalTitle: name,
          year: yearFromDate(item.aired_on),
          poster: poster?.startsWith('/system/animes/')
            ? { url: shikimoriOrigin + poster, type: 'poster' }
            : undefined,
          ratings: validScore(score) ? [{ source: 'shikimori', value: score, max: 10 }] : undefined,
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
    const tmdb = (endpoint: string, suffix = '') =>
      this.json(`https://api.themoviedb.org/3/${endpoint}?${params}${suffix}`, { signal });

    let id = ids.tmdb;
    if (!id && ids.imdb) {
      const matches = await tmdb(`find/${ids.imdb}`, '&external_source=imdb_id');
      const [match] = titles(matches, type === 'movie' ? 'movie_results' : 'tv_results');
      if (match) id = String(match.id);
    }
    if (!id) return [];

    const mapItems = (payload: unknown): MediaItem[] =>
      titles(payload, 'results').flatMap((item): MediaItem[] => {
        const title = text(type === 'movie' ? item.title : item.name);
        if (!title || String(item.id) === id || item.adult) return [];
        const poster = text(item.poster_path);
        const score = item.vote_average;
        return [
          {
            id: `tmdb-${path}-${item.id}`,
            type,
            ids: { tmdb: String(item.id) },
            title,
            originalTitle: text(type === 'movie' ? item.original_title : item.original_name),
            year: yearFromDate(type === 'movie' ? item.release_date : item.first_air_date),
            poster: poster?.startsWith('/')
              ? { url: `https://image.tmdb.org/t/p/w500${poster}`, type: 'poster' }
              : undefined,
            ratings: validScore(score) ? [{ source: 'tmdb', value: score, max: 10 }] : undefined,
          },
        ];
      });
    const recommended = mapItems(await tmdb(`${path}/${id}/recommendations`));
    return recommended.length ? recommended : mapItems(await tmdb(`${path}/${id}/similar`));
  }

  private async json(url: string, init: RequestInit): Promise<unknown> {
    const response = await this.egress.fetch(url, init);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Recommendation provider unavailable');
    }
    return response.json();
  }
}

function yearFromDate(date: unknown): number | undefined {
  return Number(text(date)?.slice(0, 4)) || undefined;
}
