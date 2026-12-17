import { createContext } from 'react';

export const WatchTargetContext = createContext<((target?: string) => void) | null>(null);
export const WatchingContext = createContext<((title?: string) => void) | null>(null);
