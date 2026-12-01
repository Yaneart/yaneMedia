import { useRef } from 'react';

import { IconButton } from './IconButton';
import { CloseIcon, SearchIcon } from './Icons';
import { Input, type InputProps } from './Input';

export type SearchInputProps = Omit<
  InputProps,
  'type' | 'label' | 'hint' | 'error' | 'ref' | 'value' | 'defaultValue' | 'onChange'
> & {
  'aria-label': string;
  value: string;
  onQueryChange: (query: string) => void;
};

export function SearchInput({
  className = '',
  placeholder = 'Поиск...',
  value,
  onQueryChange,
  ...props
}: SearchInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="relative w-full">
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-text-secondary"
      />
      <Input
        {...props}
        ref={inputRef}
        type="search"
        placeholder={placeholder}
        value={value}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
        className={['pr-12 pl-12 [&::-webkit-search-cancel-button]:hidden', className].join(' ')}
      />
      {value.length > 0 && !props.disabled && !props.readOnly && (
        <IconButton
          aria-label="Очистить поиск"
          variant="ghost"
          size="small"
          className="absolute top-1/2 right-1 -translate-y-1/2"
          onClick={() => {
            onQueryChange('');
            inputRef.current?.focus();
          }}
        >
          <CloseIcon aria-hidden="true" className="size-5" />
        </IconButton>
      )}
    </div>
  );
}
