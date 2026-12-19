import type { FetchAppointmentsResponse } from '../messages';
import { buildExport, clinicDayKey, type AppointmentExport } from '../appointments/appointments';
import type { Settings } from '../settings/settings';

export const DAYS_AHEAD = 6; // today and the next six days
export const WIDE_DAYS_AHEAD = 60; // the hourly sync: today and the next 60 days (the server accepts up to 62)

/** What a sync turn did. `skipped` is not a failure: nothing was read or sent, and the next turn tries again. */
export type SyncOutcome = { kind: 'sent' } | { kind: 'skipped'; reason: string } | { kind: 'failed'; text: string; transient?: boolean };

/** Everything that touches the browser or the server, injected so the decision logic is testable. */
export interface CalendarSyncDeps {
  loadSettings(): Promise<Settings>;
  isSignedIn(): Promise<boolean>;
  findEyefinityTab(): Promise<{ id: number } | null>;
  /** Is a booking dialog (Add Appointment, or Add New Patient inside it) open in that Eyefinity tab right now? */
  dialogOpen(tabId: number): Promise<boolean>;
  /** Closes the dialog when the runner can prove it is a stopped booking's leftover; true = it closed one. */
  clearStrayDialog(tabId: number): Promise<boolean>;
  readAppointments(tabId: number, from: string, to: string): Promise<FetchAppointmentsResponse | undefined>;
  send(payload: AppointmentExport): Promise<unknown>;
  now(): Date;
  /** Resolves once the tab has finished loading (or after a time limit), so a page in the middle of a reload can answer. */
  waitTabLoaded(tabId: number): Promise<void>;
}

/** Chrome's errors for a page that went away or was still loading when it was asked (it reloaded or moved on). */
const pageGone = (err: unknown) => /Receiving end does not exist|message channel closed|Could not establish connection/i.test(err instanceof Error ? err.message : String(err));


/**
 * Reads today and the next six days from the open Eyefinity calendar and sends them to the server (which updates a visit
 * it already has). Runs as a job in the runner's queue, so it never overlaps a booking task. It skips without reading
 * while a booking dialog is open in Eyefinity (a half-done booking left behind does not hold it), and never sends a partial read: the server would take the missing days for cancellations.
 * `daysAhead`: 6 for the 5-minute sync, 60 for the hourly one (a plain data read either way: it never switches the calendar the operator sees).
 * `watching`: the runner is waiting on an open new-patient form.
 */
export async function runCalendarSync(deps: CalendarSyncDeps, watching: boolean, daysAhead = DAYS_AHEAD): Promise<SyncOutcome> {
  const skip = (reason: string): SyncOutcome => ({ kind: 'skipped', reason });
  if (watching) return skip('A new patient form is open.');
  const now = deps.now();
  if (!(await deps.loadSettings()).appointmentsUrl) return skip('No server set.');
  if (!(await deps.isSignedIn())) return skip('Not signed in.');
  const tab = await deps.findEyefinityTab();
  if (!tab) return skip('Eyefinity is not open.');
  if ((await deps.dialogOpen(tab.id)) && !(await deps.clearStrayDialog(tab.id))) return skip('A booking dialog is open in Eyefinity.');
  const from = clinicDayKey(now);
  const to = new Date(Date.parse(`${from}T00:00:00Z`) + daysAhead * 86_400_000).toISOString().slice(0, 10);
  // The Eyefinity page may be reloading (signed in again, F5, another page): wait for it, and ask once more.
  let read: FetchAppointmentsResponse | undefined;
  try {
    read = await deps.readAppointments(tab.id, from, to);
  } catch (err) {
    if (!pageGone(err)) throw err;
    await deps.waitTabLoaded(tab.id);
    try {
      read = await deps.readAppointments(tab.id, from, to);
    } catch (again) {
      if (!pageGone(again)) throw again;
      // `transient`: often just a page still loading, so the runner treats the first one in a row softly.
      return { kind: 'failed', transient: true, text: 'The Eyefinity page is not answering. Reload it (F5); the calendar syncs again within 5 minutes.' };
    }
  }
  if (!read) return { kind: 'failed', text: 'Could not read the calendar. Reload Eyefinity (F5).' };
  if (!read.ok) return /calendar is not loaded/i.test(read.error) ? skip('The calendar is not open.') : { kind: 'failed', text: read.error };
  // A partial read would look like cancellations to the server, so it is not sent.
  if (read.incompleteWeeks.length > 0) return { kind: 'failed', text: 'The calendar was not fully read. Trying again soon.' };
  await deps.send(buildExport(from, to, read.appointments, now, undefined, read.provider, read.services));
  return { kind: 'sent' };
}
