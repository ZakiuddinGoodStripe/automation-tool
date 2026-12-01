import { useSyncExternalStore } from 'react';
import { SYNCING_KEY } from '@/src/ehrRunner/runState';

// Reading the Eyefinity calendar flips its week view for a moment, so it must never overlap with a task that is filling
// the scheduler. The sync says so here (and in storage, where the background runner looks before each task); the task
// buttons wait while it reads.
let syncing = false;
const subscribers = new Set<() => void>();

export async function setSyncing(on: boolean): Promise<void> {
  syncing = on;
  subscribers.forEach((fn) => fn());
  await browser.storage.session.set({ [SYNCING_KEY]: on ? Date.now() : 0 }).catch(() => undefined);
}

/** True while the calendar is being read for the server. */
export function useSyncing(): boolean {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
      };
    },
    () => syncing,
  );
}
