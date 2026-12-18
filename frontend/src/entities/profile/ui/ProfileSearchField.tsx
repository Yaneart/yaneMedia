import { useId, type ReactNode } from 'react';
import { SearchInput } from '@/shared';
import type { useProfileSearchDraft } from '../model/useProfileSearchDraft';
import { maximumProfileSearchInputLength } from '../model/profileSearch';

export function ProfileSearchField({
  searchValue,
  setSearchValue,
  isSearchDraftPending,
  term,
  valid,
  inputClassName,
  placeholder = '',
  actions,
}: ReturnType<typeof useProfileSearchDraft> & {
  inputClassName?: string;
  placeholder?: string;
  actions?: ReactNode;
}) {
  const hintId = useId();
  const invalid = !isSearchDraftPending && !!term && !valid;
  return (
    <div className="space-y-2 sm:space-y-3">
      <SearchInput
        data-page-search
        aria-label="Поиск по имени или адресу"
        aria-describedby={hintId}
        aria-invalid={invalid || undefined}
        autoCapitalize="none"
        spellCheck={false}
        maxLength={maximumProfileSearchInputLength}
        value={searchValue}
        placeholder={placeholder}
        className={inputClassName}
        onQueryChange={setSearchValue}
      />
      <div className="flex items-center gap-2">
        <p id={hintId} className="text-sm text-text-secondary">
          {invalid
            ? term.startsWith('@')
              ? 'После @ введите 3–30 латинских букв, цифр или подчёркиваний.'
              : 'Введите от 2 до 50 символов.'
            : 'Для поиска только по адресу начните с @.'}
        </p>
        {actions}
      </div>
    </div>
  );
}
