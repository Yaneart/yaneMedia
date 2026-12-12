import type { Ref } from 'react';
import { Input } from '@/shared';

export function KidsPinInput({
  value,
  onChange,
  inputRef,
  disabled,
  newPin = false,
}: {
  value: string;
  onChange: (value: string) => void;
  inputRef?: Ref<HTMLInputElement>;
  disabled?: boolean;
  newPin?: boolean;
}) {
  return (
    <Input
      ref={inputRef}
      label={newPin ? 'Новый PIN-код' : 'PIN-код'}
      type="password"
      inputMode="numeric"
      autoComplete={newPin ? 'new-password' : 'off'}
      pattern="[0-9]{4}"
      required
      placeholder="••••"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.value.replace(/[^0-9]/g, '').slice(0, 4))}
      className="min-h-12 text-center font-mono text-lg tracking-[0.55em] indent-[0.55em]"
    />
  );
}
