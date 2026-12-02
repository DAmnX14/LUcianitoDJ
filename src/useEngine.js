import { useSyncExternalStore } from 'react';
import { engine } from './engine.js';

export function useEngine() {
  return useSyncExternalStore(engine.subscribe, engine.getSnapshot);
}
