import { createContext } from 'react';

export const LiveSocketContext = createContext<() => WebSocket | undefined>(() => undefined);
export const WatchTargetContext = createContext<((target?: string) => void) | null>(null);
export const WatchingContext = createContext<((title?: string) => void) | null>(null);
