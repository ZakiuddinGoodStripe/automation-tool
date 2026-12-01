import type { FillReport } from '../messages';

/**
 * What the background's Eyefinity runner is doing, shared with the side panel (it shows it) and the web app (it asks).
 * Kept in storage.session: memory only, extension pages only, gone when the browser closes (the notes name patients).
 */
export type Note = { kind: 'info' | 'error' | 'refill'; text: string };
export type RunState = {
  /** Requests waiting their turn, in order. */
  queue: string[];
  /** The one being worked on now, and what it is doing. */
  busy: { id: string; step: string } | null;
  /** Why a request stopped and what a person has to do; cleared when it runs again. */
  notes: Record<string, Note>;
  reports: Record<string, FillReport>;
  /** Waiting for the operator to save an Add New Patient form; the queue waits too. */
  watching: string | null;
};
export const RUN_STATE_KEY = 'chartfill.runState';
export const EMPTY_RUN_STATE: RunState = { queue: [], busy: null, notes: {}, reports: {}, watching: null };

/**
 * How far a booking got, kept across restarts (ids and times only, no patient data). `before` is the patient's
 * visits on that day before the slot was opened, so the saved one is told apart from any other; `step` says what was
 * last filled, so a run after a dialog closed without Save never opens a second slot on its own.
 */
export type Stage = { before: string[]; step: 'opened' | 'patient' | 'filled'; at: number };
export const STAGES_KEY = 'chartfill.pendingStages';

/** Set by the panel's calendar sync while it reads Eyefinity (a timestamp), so the runner waits; 0 when idle. */
export const SYNCING_KEY = 'chartfill.syncingAt';
/** A sync older than this is taken as dead (the panel closed mid-read). */
export const SYNC_STALE_MS = 2 * 60_000;

export async function readRunState(): Promise<RunState> {
  const s = (await browser.storage.session.get(RUN_STATE_KEY))[RUN_STATE_KEY] as RunState | undefined;
  return { ...EMPTY_RUN_STATE, ...s };
}
