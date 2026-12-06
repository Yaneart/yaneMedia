import { useId } from 'react';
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
  hintClassName = '',
}: ReturnType<typeof useProfileSearchDraft> & {
  inputClassName?: string;
  placeholder?: string;
  hintClassName?: string;
}) {
  const hintId = useId();
  const invalid = !isSearchDraftPending && !!term && !valid;
  return (
    <div className="space-y-2">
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
      <p id={hintId} className={`text-sm text-text-secondary ${hintClassName}`}>
        {invalid
          ? term.startsWith('@')
            ? 'После @ введите 3–30 латинских букв, цифр или подчёркиваний.'
            : 'Введите от 2 до 50 символов.'
          : 'Введите имя или его часть. Начните с @, чтобы искать только по адресу.'}
      </p>
    </div>
  );
}
