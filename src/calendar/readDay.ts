import { collectAppointments, parseDateKey, type Appointment, type RawEvent } from '../appointments/appointments';
import { dayShading, providerProblem, type DayArea, type ShadedTime } from './openSlot';

/** What reading a day needs from the page; injected so the decisions are testable. */
export interface ReadDayDeps {
  /** Is the Add Appointment dialog showing? */
  dialogOpen(): boolean;
  /** The names selected in the Resource box now. */
  shownNames(): string[];
  /** Every provider in the Resource box. */
  options(): { value: string; text: string }[];
  /** The value of the one provider shown; undefined with none or several. */
  shownId(): string | undefined;
  /** Chooses the provider in the Resource box (the side panel's read only). */
  pickProvider(provider: string): Promise<void>;
  /** One range of visits from the server: every provider's, each with its resourceId. */
  fetchEvents(from: Date, toExclusive: Date): Promise<RawEvent[]>;
  /** Is the day in the week the calendar shows now? */
  weekOnScreen(day: Date): boolean;
  readAreas(date: string): DayArea[] | null;
  /** Shows the day's week, reads the shading, and puts the operator's week back. Never called while a dialog is open. */
  readAreasAfterWeekSwitch(day: Date, date: string): Promise<DayArea[] | null>;
}

const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * One provider's visits on one day, and how the calendar shades that day. The visits come from the server by data, so
 * they never need the screen: not an open dialog, not the provider shown (the provider's resource id is looked up in the
 * Resource box and the same data holds every provider). Only the shading is read from the screen, so it is read only when
 * that provider and that week are shown, and the week is switched for it only when no dialog is open. `pick` (the side
 * panel, working that visit) chooses the provider in the Resource box first and refuses to run over a dialog.
 */
export async function readDayData(deps: ReadDayDeps, date: string, provider: string, pick: boolean): Promise<{ appointments: Appointment[]; areas: ShadedTime[] | null }> {
  const dialog = deps.dialogOpen();
  let resourceId: string | undefined;
  let shown = true; // the provider's column is the one on screen
  if (pick) {
    if (dialog) throw new Error('A dialog is open in Eyefinity. Close it first.');
    await deps.pickProvider(provider);
  }
  const problem = providerProblem(deps.shownNames(), provider);
  if (!problem) {
    resourceId = deps.shownId();
    if (resourceId === undefined) throw new Error("Choose exactly one provider in Eyefinity's Resource box, then try again.");
  } else {
    const hits = deps.options().filter((o) => same(o.text, provider));
    if (hits.length !== 1) throw new Error(problem);
    resourceId = hits[0]!.value;
    shown = false;
  }
  const day = parseDateKey(date);
  if (!day) throw new Error('Choose a valid date.');
  const result = await collectAppointments(deps.fetchEvents, day, day, resourceId);
  if (result.incompleteWeeks.length) {
    throw new Error(result.error ? `Could not read Eyefinity's calendar: ${result.error}` : 'The calendar did not finish loading that week. Try again.');
  }
  let areas: DayArea[] | null = null;
  if (shown) {
    if (deps.weekOnScreen(day)) areas = deps.readAreas(date);
    else if (!dialog) areas = await deps.readAreasAfterWeekSwitch(day, date);
  }
  return { appointments: result.appointments.filter((a) => a.date === date), areas: areas && areas.length ? dayShading(areas) : null };
}
