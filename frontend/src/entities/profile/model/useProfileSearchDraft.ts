import { useSearchDraft } from '@/shared/model/useSearchDraft';
import { isValidProfileSearch, normalizeProfileSearch } from './profileSearch';

export function useProfileSearchDraft(
  urlQuery: string | null,
  replaceUrlQuery: (query: string) => void,
) {
  const term = normalizeProfileSearch(urlQuery ?? '');
  const { searchValue, setSearchValue, isSearchDraftPending } = useSearchDraft(
    term,
    replaceUrlQuery,
    normalizeProfileSearch,
  );
  return {
    searchValue,
    setSearchValue,
    isSearchDraftPending,
    term,
    valid: isValidProfileSearch(term),
  };
}
