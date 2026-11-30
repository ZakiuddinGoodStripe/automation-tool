import { useSyncExternalStore } from 'react';

// Reading the Eyefinity calendar flips its week view for a moment, so it must never overlap with a task that is filling
// the scheduler. Whoever is working says so here; the auto-sync waits, and the task buttons wait while it reads.
let syncing = false;
let filling = false;
const subscribers = new Set<() => void>();

export function setSyncing(on: boolean): void {
  syncing = on;
  subscribers.forEach((fn) => fn());
}
export const setFilling = (on: boolean): void => {
  filling = on;
};
export const isFilling = (): boolean => filling;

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
