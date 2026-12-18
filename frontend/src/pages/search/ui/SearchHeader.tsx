import type { ReactNode } from 'react';

import { maximumMediaSearchQueryLength } from '@/entities/media';
import { Button, SearchInput, YaneMark, YaneMarkField } from '@/shared';

const searchSuggestions = ['Дюна', 'Игра престолов', 'Фрирен'] as const;
const layoutClass =
  'search-page-header-layout relative [grid-area:1/1] rounded-card border border-context-border/80 bg-surface/35';
const headingClass = 'text-2xl font-semibold tracking-tight text-text-primary sm:text-3xl';

type CatalogSearchControls = {
  value: string;
  onQueryChange: (value: string) => void;
  onSuggestion: (value: string) => void;
};

export function SearchHeader({
  catalog,
  peopleField,
  tabs,
}: { tabs: ReactNode } & (
  | { catalog: CatalogSearchControls; peopleField?: never }
  | {
      catalog?: never;
      peopleField: ReactNode;
    }
)) {
  return (
    <header className="@container/search-header relative isolate grid overflow-hidden rounded-card border border-context-border bg-linear-to-br from-watermark/38 via-watermark/26 to-watermark/32 p-1.5 shadow-surface sm:p-3">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <YaneMarkField />
        <YaneMark className="absolute -top-20 -right-12 hidden size-80 rotate-12 text-watermark opacity-watermark sm:block" />
      </div>

      <div className={layoutClass}>
        <div className="grid">
          <div
            inert={!catalog}
            className={catalog ? '[grid-area:1/1]' : '[grid-area:1/1] invisible'}
          >
            <p className="mb-1 text-xs font-semibold tracking-[0.14em] text-accent-text uppercase sm:mb-2 sm:text-caption">
              Поиск по каталогу
            </p>
            <h1
              data-page-heading={catalog ? true : undefined}
              tabIndex={catalog ? -1 : undefined}
              className={headingClass}
            >
              Что будем смотреть?
            </h1>
            <p className="mt-1 max-w-md text-sm text-text-secondary sm:mt-2 sm:text-body">
              Фильмы, сериалы и аниме — в одном поиске.
            </p>
          </div>

          {peopleField && (
            <div className="[grid-area:1/1]">
              <p className="mb-1 text-xs font-semibold tracking-[0.14em] text-accent-text uppercase sm:mb-2 sm:text-caption">
                Поиск людей
              </p>
              <h1 data-page-heading tabIndex={-1} className={headingClass}>
                Кого ищем?
              </h1>
              <p className="mt-1 text-sm text-text-secondary sm:mt-2 sm:text-body">
                Найдите друзей для совместного просмотра.
              </p>
            </div>
          )}
        </div>
        <div className="grid min-w-0 items-start">
          <div
            inert={!catalog}
            className={catalog ? 'min-w-0 [grid-area:1/1]' : 'min-w-0 [grid-area:1/1] invisible'}
          >
            <div>
              <SearchInput
                data-page-search={catalog ? true : undefined}
                aria-label="Название произведения"
                value={catalog?.value ?? ''}
                maxLength={maximumMediaSearchQueryLength}
                placeholder="Введите название"
                className="max-sm:text-base wide:min-h-12"
                onQueryChange={(value) => catalog?.onQueryChange(value)}
              />
            </div>

            <div className="mt-2 flex items-end gap-2 sm:mt-3">
              <div className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-2">
                <span className="text-xs text-text-secondary sm:text-caption">Попробуйте:</span>
                <div className="flex flex-wrap items-center gap-1 sm:gap-2">
                  {searchSuggestions.map((suggestion) => (
                    <Button
                      key={suggestion}
                      variant="ghost"
                      size="small"
                      className="rounded-full bg-watermark/10 whitespace-nowrap text-text-primary hover:bg-watermark/20 max-sm:px-1.5 max-sm:text-xs lg:max-2xl:px-2"
                      onClick={() => catalog?.onSuggestion(suggestion)}
                    >
                      {suggestion}
                    </Button>
                  ))}
                </div>
              </div>
              {tabs}
            </div>
          </div>

          {peopleField && <div className="min-w-0 [grid-area:1/1]">{peopleField}</div>}
        </div>
      </div>
    </header>
  );
}
