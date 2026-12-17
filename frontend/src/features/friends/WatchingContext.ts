import { createContext } from 'react';

export const WatchingContext = createContext<((title?: string) => void) | null>(null);
