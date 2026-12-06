import { useSearchDraft } from '@/shared/model/useSearchDraft';
import { normalizeMediaSearchQuery } from './mediaSearchQuery';

export function useMediaSearchDraft(urlQuery: string, replaceUrlQuery: (query: string) => void) {
  return useSearchDraft(urlQuery, replaceUrlQuery, normalizeMediaSearchQuery);
}
