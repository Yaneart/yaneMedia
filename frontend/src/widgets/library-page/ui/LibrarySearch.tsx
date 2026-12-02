import { SearchInput } from '@/shared';

type LibrarySearchProps = {
  label: string;
  query: string;
  visibleCount: number;
  totalCount: number;
  incomplete?: boolean;
  onQueryChange: (query: string) => void;
};

export function LibrarySearch({
  label,
  query,
  visibleCount,
  totalCount,
  incomplete = false,
  onQueryChange,
}: LibrarySearchProps) {
  const hasQuery = query.trim().length > 0;
  const countLabel = hasQuery
    ? `Найдено: ${visibleCount}${incomplete ? '' : ` из ${totalCount}`}`
    : `${incomplete ? 'Загружено' : 'Всего'}: ${totalCount}`;

  return (
    <div className="mb-5 flex flex-col gap-3 rounded-card border border-context-border bg-surface-elevated p-4 sm:flex-row sm:items-center">
      <div className="w-full sm:max-w-md">
        <SearchInput
          aria-label={label}
          value={query}
          maxLength={100}
          autoComplete="off"
          placeholder="Найти по названию"
          onQueryChange={onQueryChange}
        />
      </div>

      <p className="shrink-0 text-caption text-text-secondary sm:ml-auto">{countLabel}</p>
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {hasQuery
          ? visibleCount > 0
            ? `Найдено произведений: ${visibleCount}.`
            : incomplete
              ? ''
              : 'В библиотеке ничего не найдено.'
          : ''}
      </p>
    </div>
  );
}
