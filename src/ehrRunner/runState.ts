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
  /** Waiting for the operator to save an Add New Patient form (request, its tab, give up at `until`); the queue waits too. */
  watching: { id: string; tabId: number; until: number } | null;
  /** The last automatic calendar sync that sent or failed (a skipped turn leaves it as it was). */
  lastSync: { at: number; ok: boolean; text?: string } | null;
  /** The last hourly (60-day) sync that sent or failed, kept apart so the next 5-minute one does not hide it. */
  lastWideSync?: { at: number; ok: boolean; text?: string } | null;
  /** Why the last sync turn was skipped (a booking in progress, Eyefinity not open…); null once a turn sends or fails. */
  syncWait: string | null;
  /** Bookings that failed cleanly and will run again by themselves at `at`; `count` tries so far; `text` the last reason. */
  retries: Record<string, { count: number; at: number; text: string }>;
};
export const RUN_STATE_KEY = 'chartfill.runState';
export const EMPTY_RUN_STATE: RunState = { queue: [], busy: null, notes: {}, reports: {}, watching: null, lastSync: null, syncWait: null, retries: {} };

/** The queue's id for the automatic calendar sync. Not a request: it never shows as a task. */
export const SYNC_JOB = 'calendar-sync';
/** Writing changed patient details into their charts: a turn in the same queue, so it never overlaps a booking. */
export const PATIENT_JOB = 'patient-updates';
/** The hourly sync of the next 60 days: the same job in the queue under its own id, silent in the UI's sync status. */
export const SYNC_WIDE_JOB = 'calendar-sync-wide';
export const isSyncJob = (id: string | null | undefined) => id === SYNC_JOB || id === SYNC_WIDE_JOB;

/** A booking's slot, as ChartFill filled it. */
export type StageSlot = { type: string; provider: string; date: string; startTime: string; endTime: string; notes?: string };

/**
 * How far a booking got, kept across restarts in storage.local (ids, the slot and times only: no patient data on disk). `before` is the patient's
 * visits on that day before the slot was opened, so the saved one is told apart from any other; `step` says what was
 * last filled, so a run after a dialog closed without Save never opens a second slot on its own.
 * `slot` is the slot the form was filled for and `request` what is needed to look for that visit (the patient and the
 * slot), both set when step becomes 'filled': the request may be changed or cancelled in the web app after Save, and the
 * visit in Eyefinity is then still the one at that slot. `adopt` is a visit already in Eyefinity (booked by phone, or by
 * another request) that the operator is asked to confirm is this booking; it is reported only while it is still there.
 */
export type Stage = {
  before: string[];
  step: 'opened' | 'patient' | 'filled';
  at: number;
  slot?: StageSlot;
  request?: {
    id: string;
    patient: { firstName: string; lastName: string; existingPatientId?: string };
    appointment: StageSlot;
    /** A move only: what says the old visit must be gone before the new one is reported. */
    status?: 'approved' | 'move_in_ehr' | 'cancel_in_ehr' | 'scheduled';
    externalAppointmentId?: string;
    previousAppointment?: StageSlot;
  };
  adopt?: string;
  /** How many times ChartFill closed this booking's unsaved form and booked it again by itself. */
  rebooks?: number;
  /** When Save was pressed and Eyefinity may have taken it (it closed the form, or the outcome is unknown). Such a visit may show on the calendar late, so it is never booked again by itself. */
  savedAt?: number;
  /**
   * Written just before Save is clicked and dropped once Save answers. Still here after a restart or a lost reply: the
   * visit may be saved, so it is looked for like an accepted one and never booked again by itself.
   */
  pressing?: number;
};
export const STAGES_KEY = 'chartfill.pendingStages';
/** Each stage's `request` (it names the patient), kept apart in storage.session: memory only, gone when the browser closes. */
export const STAGE_REQUESTS_KEY = 'chartfill.stageRequests';

/** The last runs' step-by-step trace, in storage.session (its notes name patients), for finding out why a live run failed. */
export const RUN_LOG_KEY = 'chartfill.runLog';

/**
 * The state after the background was stopped mid-run: the busy request goes first in the queue again, and a watch on
 * an open patient form is kept until it runs out, so the queue does not fill that form with someone else.
 */
export function restoreRunState(kept: RunState, now: number): RunState {
  const queue = kept.busy ? [kept.busy.id, ...kept.queue.filter((x) => x !== kept.busy!.id)] : kept.queue;
  const w = kept.watching as unknown;
  const alive = typeof w === 'object' && w !== null && typeof (w as { until?: unknown }).until === 'number' && (w as { until: number }).until > now;
  return { ...kept, queue, busy: null, watching: alive ? kept.watching : null };
}

export async function readRunState(): Promise<RunState> {
  const s = (await browser.storage.session.get(RUN_STATE_KEY))[RUN_STATE_KEY] as RunState | undefined;
  return { ...EMPTY_RUN_STATE, ...s };
}
