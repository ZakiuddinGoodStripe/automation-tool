import type {
  ApplyFillResponse,
  CaptureSchemaResponse,
  ClickNewPatientResponse,
  CloseApptDialogResponse,
  CancelVisitResponse,
  FindVisitResponse,
  FillReport,
  ClickSearchResponse,
  OpenSlotResponse,
  OpenVisitResponse,
  PressSaveResponse,
  ReadApptFieldsResponse,
  ReadApptSlotResponse,
  ReadDayResponse,
  SelectPatientRowResponse,
  SetConfirmationResponse,
  VerifyEhrPatientResponse,
  VisitNoteResponse,
} from '../messages';
import { composeNote, hasBlock, noteBlock, sameNote, swapNoteLines } from '../appointments/visitNote';
import { ClaimRefusedError, type SendDeps } from '../api/sendAppointments';
import { listPendingRequests, markEhrConfirmation, markRequestCancelled, markRequestScheduled, markVisitNote } from '../api/pendingRequests';
import { claimRequest, clientId } from '../api/claimRequest';
import { sendEhrNote } from '../api/ehrNote';
import { exactRow } from '../patientSearch/pickRow';
import { dialogSlotProblem } from '../calendar/openSlot';
import {
  confirmationDue,
  findMovedAppointment,
  findSavedAppointment,
  noteBehind,
  patientVisitIds,
  stillBooked,
  taskKind,
  toConfirmationLabel,
  toEhrDate,
  toEhrTime,
  toFormValues,
  toPatientFormValues,
  type PendingRequest,
  type SavedMatch,
} from '../appointments/pendingRequests';
import { clinicDayKey, parseDateKey, toDateKey, type Appointment } from '../appointments/appointments';
import { DAYS_AHEAD, WIDE_DAYS_AHEAD, type SyncOutcome } from './calendarSync';
import { readExamTabs } from './examTabs';
import { EMPTY_RUN_STATE, RUN_LOG_KEY, RUN_STATE_KEY, restoreRunState, STAGE_REQUESTS_KEY, STAGES_KEY, SYNC_JOB, SYNC_WIDE_JOB, PATIENT_JOB, isSyncJob, type Note, type RunState, type Stage } from './runState';

// The Eyefinity runner, in the background: does each request's Eyefinity task start to finish, one at a time, whether
// or not the side panel is open. Started by the web app (Create, Confirm) and by the panel's buttons.

const STAGE_DAYS = 14;
const RUN_LOG_KEEP = 30;
// The waits before each calendar read after Save (about 19 s in all): Eyefinity redraws the calendar a moment after it saves.
// A stage this young is a booking this computer is still holding; its claim is renewed while it waits for a person.
const HELD_STAGE_MS = 30 * 60_000;
const FIND_VISIT_DAYS = 90;
// The waits before each automatic retry of a booking whose slot could not be opened (3 retries after the first try).
const RETRY_WAITS = [60_000, 120_000, 300_000];
// The wait before the one extra calendar sync after a first "page not answering".
const SYNC_RETRY_MS = 30_000;
const SYNC_DAYS_AHEAD = DAYS_AHEAD;
// At most this many times a booking whose form never saved is closed and booked again without a person.
const MAX_REBOOKS = 2;
// How often the calendar is read again after the old visit of a move was cancelled.
const CANCEL_CHECKS = 4;
const CANCEL_CHECK_MS = 1500;
const FORM_SETTLE_STEP_MS = 300;
const FORM_SETTLE_MAX_MS = 3000;
const SAVE_READ_WAITS = [1000, 1500, 2000, 2500, 3000, 4000, 5000];
// How long the opened visit may take to show its note, and how long a blank one is given to fill in.
const NOTE_LOAD_MS = 5000;
const BLANK_NOTE_WAIT_MS = 2000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const dayLabel = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};
const slotText = (s: { date: string; startTime: string; provider: string }) => `${dayLabel(s.date)} ${toEhrTime(s.startTime)} (${s.provider})`;

/** The panel button's words for a request's next run; messages name the same words. */
export function nextLabel(r: PendingRequest, stage: Stage | undefined): string {
  const kind = taskKind(r);
  if (kind === 'move_in_ehr') return stage?.step === 'filled' ? "Confirm it's moved" : 'Move it in Eyefinity';
  if (kind === 'cancel_in_ehr') return "Confirm it's cancelled";
  if (kind === 'confirm_in_ehr') return !confirmationDue(r) && noteBehind(r) ? 'Write the note in Eyefinity' : `Set ${toConfirmationLabel(r)} in Eyefinity`;
  if (stage?.step === 'filled') return "Confirm it's saved";
  return stage ? 'Continue' : 'Open slot and fill';
}

function friendly(err: unknown): string {
  if (err instanceof Error && /Receiving end/i.test(err.message)) {
    return 'Eyefinity needs a reload. Open Appointments > Calendar, press F5, then try again.';
  }
  return err instanceof Error ? err.message : String(err);
}

/** Thrown to stop a run with a note for a person. */
class Stop extends Error {
  constructor(readonly note: Note) {
    super(note.text);
  }
}
const stop = (kind: Note['kind'], text: string) => new Stop({ kind, text });
/** A stop where nothing was opened or saved, so the run may be tried again by itself. */
class RetryStop extends Stop {}

/** A note in the words of a move's own button: the booking's texts name the buttons of a new booking. A 'refill' note has its own button. */
const inMoveWords = (note: Note, r: PendingRequest, stage: Stage | undefined): Note =>
  taskKind(r) === 'move_in_ehr' && note.kind !== 'refill' ? { ...note, text: note.text.replace(/Confirm it's saved|Try again|Continue/g, nextLabel(r, stage)) } : note;

/** The request with the slot a 'filled' stage was filled for: staff may have changed the slot since, and the visit is still at the old one. */
const asFilled = (r: PendingRequest, stage: Stage | undefined): PendingRequest => (stage?.step === 'filled' && stage.slot ? { ...r, appointment: stage.slot } : r);

/** What a stage keeps of a request to look for its visit later, even when the request is gone from the list. */
const snapshotOf = (r: PendingRequest): NonNullable<Stage['request']> => ({
  id: r.id,
  patient: { firstName: r.patient.firstName, lastName: r.patient.lastName, existingPatientId: r.patient.existingPatientId },
  appointment: { ...r.appointment },
  // A move's visit is only done once the old one is gone, even when the request has left the list.
  ...(taskKind(r) === 'move_in_ehr' ? { status: r.status, externalAppointmentId: r.externalAppointmentId, previousAppointment: r.previousAppointment } : {}),
});
const PRESS_UNKNOWN =
  "ChartFill was stopped while pressing Save, and the visit is not on the calendar, so it will not book it again by itself. Check Eyefinity. If the visit is not there, press Stop this booking in the ChartFill side panel, then start it again.";

const filledStage = (r: PendingRequest, before: string[], adopt?: string, rebooks?: number): Stage => ({
  before,
  step: 'filled',
  at: Date.now(),
  slot: { ...r.appointment },
  request: snapshotOf(r),
  ...(adopt ? { adopt } : {}),
  ...(rebooks ? { rebooks } : {}),
});

/** Which of the form's own fields did not take what the request wants. Save is never pressed over one: a wrong time, length or type would be booked. */
function unsetField(r: PendingRequest, report: FillReport): string {
  const want = toFormValues(r);
  const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const after = "Set it in Eyefinity and click Save yourself, then press Confirm it's saved.";
  if (!want['appointment.duration']) {
    return `Eyefinity has no ${mins(r.appointment.endTime) - mins(r.appointment.startTime)}-minute Duration for ${toEhrTime(r.appointment.startTime)} to ${toEhrTime(r.appointment.endTime)}, so Duration was not set. ${after}`;
  }
  for (const [key, title] of [['appointment.type', 'Service type'], ['appointment.duration', 'Duration'], ['appointment.startTime', 'Time']] as const) {
    const res = report.results.find((x) => x.key === key);
    // 'kept' Service type / Duration: Eyefinity's own default may be showing; the live form is checked (and fixed) next.
    const bad = key === 'appointment.startTime' ? ['invalid', 'notFound', 'kept'] : ['invalid', 'notFound'];
    if (res ? bad.includes(res.status) : report.notBound.includes(key)) {
      return `${title} was not set: ${want[key]} was wanted, and Eyefinity shows ${res?.value || 'nothing'}. ${after}`;
    }
  }
  return '';
}

const clockOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const minutesOf = (s: { startTime: string; endTime: string }) => clockOf(s.endTime) - clockOf(s.startTime);
type FormNow = { type: string; typeValue: string; duration: string; durationValue: string; time: string };
const normText = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
/** Which of Service type, Duration and Time show something other than the booking wants (the three that decide what is booked). */
function formDiffs(r: PendingRequest, now: FormNow): { key: 'appointment.type' | 'appointment.duration' | 'appointment.startTime'; title: string; want: string; shown: string }[] {
  const want = toFormValues(r);
  const shown = { 'appointment.type': [now.type, now.typeValue], 'appointment.duration': [now.duration, now.durationValue], 'appointment.startTime': [now.time] } as const;
  const out: ReturnType<typeof formDiffs> = [];
  for (const [key, title] of [['appointment.type', 'Service type'], ['appointment.duration', 'Duration'], ['appointment.startTime', 'Time']] as const) {
    const w = want[key];
    if (typeof w !== 'string') continue;
    if (!shown[key].some((v) => normText(v) === normText(w))) out.push({ key, title, want: w, shown: shown[key][0] ?? '' });
  }
  return out;
}
const sameForm = (a: FormNow, b: FormNow) => a.type === b.type && a.typeValue === b.typeValue && a.duration === b.duration && a.durationValue === b.durationValue && a.time === b.time;

/** The open Eyefinity tab, brought to the front: a tab in the background has its timers slowed down. */
/** An Eyefinity tab, counting one still loading its first page (its `url` is empty until then, only `pendingUrl` is set). */
export const isEyefinityTab = (t: { url?: string; pendingUrl?: string }) => (t.url || t.pendingUrl || '').startsWith('https://pm.eyefinity.com/');

/** Windows ChartFill opened on a patient's chart. They can be open while a booking runs. */
export const chartTabs = new Set<number>();

/** The Eyefinity tab the calendar work drives: never a tab opened for an exam fill or a chart. */
export async function findEyefinityTab(): Promise<{ id: number; windowId?: number; active: boolean } | null> {
  const examTabIds = Object.values(await readExamTabs());
  const tabs = (await browser.tabs.query({})).filter((t) => isEyefinityTab(t) && !examTabIds.includes(t.id ?? -1) && !chartTabs.has(t.id ?? -1));
  const tab = tabs.find((t) => t.active) ?? tabs[0];
  return tab?.id ? { id: tab.id, windowId: tab.windowId, active: Boolean(tab.active) } : null;
}
/**
 * The Eyefinity tab, ready to drive WITHOUT taking the person away from the web app. Chrome only slows a tab that is
 * hidden, so what is needed is a tab that is the visible one in its window, not a focused window. If Eyefinity is
 * already the visible tab of its own window, use it as is. If it sits behind the web app in the same window, move it
 * into a window of its own (not focused) instead of switching to it. SPIKE: needs a live run.
 */
async function eyefinityTabId(): Promise<number> {
  const tab = await findEyefinityTab();
  if (!tab) throw new Error('Open Eyefinity (Appointments > Calendar) in this browser, then try again.');
  if (tab.active) return tab.id; // visible in its window: not throttled, nothing to switch
  await browser.windows.create({ tabId: tab.id, focused: false, type: 'normal' }); // detach; stays behind the web app
  await sleep(1500); // the calendar redraws once it is shown in its own window
  return tab.id;
}

/** `runSync`: the calendar sync job (see calendarSync.ts); `watching` is true while a new-patient form is being waited on. */
export function createRunner(
  deps: SendDeps,
  runSync: (watching: boolean, daysAhead: number) => Promise<SyncOutcome>,
  writePatients: () => Promise<void> = async () => undefined,
) {
  let state: RunState = { ...EMPTY_RUN_STATE };
  let loaded: Promise<void> | null = null;
  let pumping = false;
  let watch: { id: string; timer: ReturnType<typeof setInterval> } | null = null;
  const returnTabs = new Map<string, number>();

  const load = () =>
    (loaded ??= browser.storage.session.get(RUN_STATE_KEY).then((s) => {
      const kept = { ...EMPTY_RUN_STATE, ...(s[RUN_STATE_KEY] as RunState | undefined) };
      // The background was stopped mid-run: that request goes first again. Safe, as each run starts by reading the
      // page and the calendar, and the stage stops a second slot from being opened. A watch on an open patient form
      // is picked up again, so the queue keeps waiting for it.
      state = restoreRunState(kept, Date.now());
      if (state.watching) watchPatientSave(state.watching.id, state.watching.tabId, state.watching.until);
    }));
  const save = (patch: Partial<RunState>) => {
    state = { ...state, ...patch };
    return browser.storage.session.set({ [RUN_STATE_KEY]: state });
  };
  // The steps of the run in progress, kept for the run log.
  let trace: { id: string; steps: { t: number; text: string }[] } | null = null;
  const step = (id: string, text: string) => {
    if (trace?.id === id) trace.steps.push({ t: Date.now(), text });
    return save({ busy: { id, step: text } });
  };
  const setNote = (id: string, note: Note | null) => {
    const notes = { ...state.notes };
    if (note) notes[id] = note;
    else delete notes[id];
    // The service keeps the note too (it knows two kinds: a 'refill' stop goes as an error), so every desk sees it and it outlives this browser. Fire and forget: never blocks or fails a booking.
    if (!isSyncJob(id)) void Promise.resolve().then(() => sendEhrNote(id, note && { kind: note.kind === 'info' ? 'info' : 'error', text: note.text }, deps)).catch((err) => console.warn('ChartFill: could not send the note to the service', err));
    return save({ notes });
  };

  async function stages(): Promise<Record<string, Stage>> {
    const stored = (await browser.storage.local.get(STAGES_KEY))[STAGES_KEY] as Record<string, Stage> | undefined;
    const cutoff = Date.now() - STAGE_DAYS * 86_400_000;
    return Object.fromEntries(Object.entries(stored ?? {}).filter(([, s]) => s.at > cutoff));
  }
  const stageRequests = async () => ((await browser.storage.session.get(STAGE_REQUESTS_KEY))[STAGE_REQUESTS_KEY] ?? {}) as Record<string, NonNullable<Stage['request']>>;
  // One write at a time: each reads all the stages and writes them back, so two at once would lose one of the changes.
  let stageWrites: Promise<unknown> = Promise.resolve();
  function setStage(id: string, stage: Stage | null): Promise<void> {
    const write = stageWrites.then(async () => {
      const next = await stages();
      const requests = await stageRequests();
      // The patient part goes to storage.session only: the stage on disk keeps ids, the slot and times.
      const { request, ...onDisk } = stage ?? ({} as Partial<Stage>);
      if (stage) next[id] = onDisk as Stage;
      else delete next[id];
      if (request) requests[id] = request;
      else if (!stage || stage.step !== 'filled') delete requests[id];
      await browser.storage.local.set({ [STAGES_KEY]: next });
      await browser.storage.session.set({ [STAGE_REQUESTS_KEY]: requests });
    });
    stageWrites = write.catch(() => undefined);
    return write;
  }
  const setRetry = (id: string, retry: RunState['retries'][string] | null) => {
    if (!retry && !state.retries[id]) return;
    const retries = { ...state.retries };
    if (retry) retries[id] = retry;
    else delete retries[id];
    return save({ retries });
  };
  const stageOf = async (id: string): Promise<Stage | undefined> => {
    const stage = (await stages())[id];
    const request = stage && (await stageRequests())[id];
    return stage && request ? { ...stage, request } : stage;
  };

  /** One provider's day, read from the Eyefinity calendar. The provider is picked in the Resource box first. */
  async function readDay(r: PendingRequest, tabId: number): Promise<Appointment[]> {
    await step(r.id, `Reading ${r.appointment.provider}'s calendar…`);
    const day = (await browser.tabs.sendMessage(tabId, { type: 'READ_DAY', date: r.appointment.date, provider: r.appointment.provider, switchProvider: true })) as
      | ReadDayResponse
      | undefined;
    if (!day) throw new Error('Reload the Eyefinity page (F5), then try again.');
    if (!day.ok) throw new Error(day.error);
    return day.appointments;
  }

  /** The calendar read after Save: the Add Appointment dialog may still be showing, and the provider is never switched. */
  async function readDayAfterSave(r: PendingRequest, tabId: number): Promise<Appointment[]> {
    await step(r.id, `Reading ${r.appointment.provider}'s calendar…`);
    const day = (await browser.tabs.sendMessage(tabId, { type: 'READ_DAY', date: r.appointment.date, provider: r.appointment.provider, switchProvider: false, whileDialogOpen: true })) as
      | ReadDayResponse
      | undefined;
    if (!day) throw new Error('Reload the Eyefinity page (F5), then try again.');
    if (!day.ok) throw new Error(day.error);
    return day.appointments;
  }

  /**
   * After Save the calendar, not the dialog, says whether the visit was saved. Reads it until `test` returns something,
   * or the waits run out. A read that fails is remembered and tried again, never fatal; `lastError` is set only when no
   * read worked at all.
   */
  async function pollCalendar<T>(r: PendingRequest, tabId: number, test: (day: Appointment[]) => T | undefined): Promise<{ hit?: T; lastError?: string }> {
    return pollAfterSave(async () => test(await readDayAfterSave(r, tabId)));
  }

  async function pollAfterSave<T>(read: () => Promise<T | undefined>): Promise<{ hit?: T; lastError?: string }> {
    let lastError: string | undefined;
    let anyRead = false;
    for (const wait of SAVE_READ_WAITS) {
      await sleep(wait);
      try {
        const hit = await read();
        anyRead = true;
        if (hit !== undefined) return { hit };
      } catch (err) {
        lastError = friendly(err);
      }
    }
    return anyRead ? {} : { lastError };
  }

  /** Eyefinity sometimes saves but leaves an empty Add Appointment shell showing. The visit is saved, so Cancel on it loses nothing; its result is ignored. */
  async function closeLeftoverDialog(tabId: number) {
    try {
      const slot = (await browser.tabs.sendMessage(tabId, { type: 'READ_APPT_SLOT' })) as ReadApptSlotResponse | undefined;
      if (slot?.open) await browser.tabs.sendMessage(tabId, { type: 'CLOSE_APPT_DIALOG' });
    } catch {
      // The visit is saved either way.
    }
  }

  // Evidence already used to close a dialog ("request id:stage time"), so one stopped booking never licenses a second close.
  const strayUsed = new Set<string>();
  /**
   * Closes the open Add Appointment dialog (Cancel: nothing is saved) when it is provably the leftover of a booking that
   * ChartFill opened and stopped on; never a dialog it cannot account for. Only when no stage anywhere is 'filled' (Save
   * may have been pressed), nobody is watched, no request other than `forId` is running, and another request than `forId`
   * has a stopped note and an 'opened' or 'patient' stage whose recorded slot IS the open dialog's slot (stages without a
   * slot never count). True = it closed one (and the dialog is gone).
   */
  async function clearStrayDialog(tabId: number, forId?: string): Promise<boolean> {
    await load();
    if (state.watching) return false;
    if (state.busy && state.busy.id !== forId && !isSyncJob(state.busy.id)) return false;
    const all = await stages();
    if (Object.values(all).some((s) => s.step === 'filled')) return false;
    let proof: [string, Stage] | undefined;
    try {
      const dialog = (await browser.tabs.sendMessage(tabId, { type: 'READ_APPT_SLOT' })) as ReadApptSlotResponse | undefined;
      if (!dialog?.open) return false;
      proof = Object.entries(all).find(
        ([id, s]) =>
          id !== forId && (s.step === 'opened' || s.step === 'patient') && state.notes[id] && s.slot && !strayUsed.has(`${id}:${s.at}`) && !dialogSlotProblem(dialog, s.slot),
      );
      if (!proof) return false;
      await browser.tabs.sendMessage(tabId, { type: 'CLOSE_APPT_DIALOG' });
      const after = (await browser.tabs.sendMessage(tabId, { type: 'READ_APPT_SLOT' })) as ReadApptSlotResponse | undefined;
      if (after?.open) return false;
    } catch {
      return false;
    }
    if (!proof) return false;
    strayUsed.add(`${proof[0]}:${proof[1].at}`);
    if (forId) await step(forId, 'Closed the dialog an earlier booking left open (nothing was saved).');
    return true;
  }

  /**
   * The patient's visits that day before Save, when no stage recorded them (the form was opened by hand, or Fill again
   * cleared the stage): without them every visit the patient already has would count as the new one.
   */
  async function visitsBefore(r: PendingRequest, tabId: number): Promise<string[]> {
    const known = (await stageOf(r.id))?.before;
    if (known) return known;
    try {
      return patientVisitIds(await readDayAfterSave(r, tabId), r);
    } catch (err) {
      throw stop('error', `Could not read ${r.appointment.provider}'s calendar before saving: ${friendly(err)} Nothing was saved. Please close the dialog and press Continue.`);
    }
  }

  /** The visit a 'filled' stage is looking for: the one the operator was asked to confirm (while it is still there), else the one that is new. */
  function savedVisit(calendar: Appointment[], r: PendingRequest, stage: Pick<Stage, 'before' | 'adopt'> | undefined): SavedMatch {
    // A move's old visit is never the new one.
    const day = taskKind(r) === 'move_in_ehr' ? calendar.filter((a) => a.appointmentId !== r.externalAppointmentId) : calendar;
    const adopted = stage?.adopt ? day.find((a) => a.appointmentId === stage.adopt && a.date === r.appointment.date && a.startTime === r.appointment.startTime) : undefined;
    if (adopted) return { ok: true, appointmentId: adopted.appointmentId, ...(typeof adopted.confirmed === 'boolean' ? { confirmed: adopted.confirmed } : {}) };
    return findSavedAppointment(day, r, stage?.before);
  }

  /** The Confirmation Status the calendar showed, in the service's words; nothing when the calendar did not say. */
  const ehrConfirmation = (confirmed?: boolean) => (confirmed === undefined ? undefined : confirmed ? 'confirmed' : 'not_confirmed');

  /**
   * Cancels the old visit of a move in Eyefinity, once, and says why when it did not. Only when nothing changed: the desk
   * still wants this same move, the new visit is on the calendar at its time, and the old one is where the move left it.
   */
  async function cancelOld(tabId: number, r: PendingRequest, newId: string, old: { date: string; startTime: string; note?: string }): Promise<string | undefined> {
    const was = r.previousAppointment;
    if (!was || old.date !== was.date || old.startTime !== was.startTime) return 'It is not at the time it was moved from.';
    const now = (await listPendingRequests(deps)).find((x) => x.id === r.id);
    const same = (a: PendingRequest['appointment'], b: PendingRequest['appointment']) => a.date === b.date && a.startTime === b.startTime && a.provider === b.provider;
    if (!now || taskKind(now) !== 'move_in_ehr' || now.externalAppointmentId !== r.externalAppointmentId || !same(now.appointment, r.appointment)) {
      return 'The appointment was changed meanwhile.';
    }
    const booked = await findVisit(r, tabId, newId);
    if (booked?.date !== r.appointment.date || booked.startTime !== r.appointment.startTime) return 'The new visit could not be seen on the calendar.';
    try {
      await closeLeftoverDialog(tabId);
      await writeMovedNote(tabId, r, was, old.note ?? '', booked);
      await step(r.id, 'Cancelling the old visit…');
      const res = (await browser.tabs.sendMessage(tabId, {
        type: 'CANCEL_VISIT',
        appointmentId: r.externalAppointmentId!,
        lastName: r.patient.lastName,
        provider: was.provider,
        date: was.date,
        startTime: was.startTime,
      })) as CancelVisitResponse | undefined;
      return res ? (res.ok ? undefined : res.error) : 'Reload the Eyefinity page (F5).';
    } catch (err) {
      return friendly(err);
    }
  }

  /**
   * Writes "Rescheduled to <date> <time>" under the old visit's note, before it is cancelled. `booked` is the new visit as
   * Eyefinity's calendar has it. Throws, with the old visit as it was, when the note cannot be saved.
   */
  async function writeMovedNote(tabId: number, r: PendingRequest, was: PendingRequest['appointment'], held: string, booked: { date: string; startTime: string }) {
    const line = `Rescheduled to ${toEhrDate(booked.date)} ${toEhrTime(booked.startTime)}`;
    if (hasBlock(held, line)) return;
    const appointmentId = r.externalAppointmentId!;
    const old = { ...r, appointment: was };
    await readDay(old, tabId); // shows its day: a visit can only be opened from the calendar shown
    await changeVisit(old, tabId, appointmentId, was, {
      type: async () => {
        await typeNote(tabId, await noteToType(old, tabId, held, (text) => (text.trim() ? `${text.trimEnd()}\n${line}` : line), "Confirm it's moved"));
      },
      saved: async () => hasBlock((await findVisit(old, tabId, appointmentId))?.note ?? '', line),
      again: "Confirm it's moved",
      what: 'the note',
    });
  }

  /** Sets the open visit's whole note, and stops when Eyefinity does not hold it afterwards. */
  async function typeNote(tabId: number, text: string) {
    const set = (await browser.tabs.sendMessage(tabId, { type: 'VISIT_NOTE', set: text })) as VisitNoteResponse | undefined;
    if (!set?.ok || !sameNote(set.value, text)) throw stop('error', 'Eyefinity did not take the note. Nothing was saved.');
  }

  /**
   * Changes a visit that is in Eyefinity: opens it by its id, checks the dialog is that visit's (`at`), lets `type` fill it,
   * presses Save once and waits until the calendar shows the change (`saved`). Before Save a failure closes the dialog, so
   * nothing half-done stays open; after it, the dialog is left for a person.
   */
  async function changeVisit(
    r: PendingRequest,
    tabId: number,
    appointmentId: string,
    at: { provider: string; date: string; startTime: string },
    { type, saved, again, what }: { type: () => Promise<void>; saved: () => Promise<boolean>; again: string; what: string },
  ) {
    await step(r.id, 'Opening the visit…');
    const opened = (await browser.tabs.sendMessage(tabId, { type: 'OPEN_VISIT', appointmentId })) as OpenVisitResponse;
    if (!opened.ok) throw stop('error', opened.error);
    let pressed = false;
    try {
      const problem = dialogSlotProblem((await browser.tabs.sendMessage(tabId, { type: 'READ_APPT_SLOT' })) as ReadApptSlotResponse, at);
      if (problem) throw stop('error', problem);
      await type();
      await step(r.id, 'Saving in Eyefinity…');
      const res = (await browser.tabs.sendMessage(tabId, { type: 'PRESS_SAVE', form: 'appointment' })) as PressSaveResponse;
      pressed = res.ok || res.pressed;
      if (!res.ok && (!res.pressed || res.blocked)) throw stop('error', `${res.error} Then press ${again}.`);
      const { hit, lastError } = await pollAfterSave(async () => ((await saved()) ? true : undefined));
      if (hit) return await closeLeftoverDialog(tabId);
      if (!res.ok) throw stop('error', `${res.error} Then press ${again}.`);
      throw stop('info', `Saved, but Eyefinity does not show ${what} yet. Press ${again} in a moment.${lastError ? ` The last calendar read failed: ${lastError}` : ''}`);
    } catch (err) {
      if (!pressed) await closeLeftoverDialog(tabId);
      throw err;
    }
  }

  /**
   * What the desk changed on a visit that stays on its day and that Eyefinity does not show yet. A type or length the desk
   * did not change is never touched, whatever Eyefinity shows.
   */
  function visitChanges(r: PendingRequest, visit: Appointment) {
    const [now, was] = [r.appointment, r.previousAppointment];
    const minutes = minutesOf(now);
    const held = visit.note ?? '';
    return {
      time: visit.startTime !== now.startTime,
      type: !!was && normText(was.type) !== normText(now.type) && normText(visit.appointmentType) !== normText(now.type),
      length: !!was && minutesOf(was) !== minutes && visit.durationMinutes !== minutes,
      // Several exam types are one Eyefinity service: then only the exam's line in the note tells them apart.
      note: !sameNote(swapNoteLines(held, was?.notes, now.notes), held),
    };
  }

  /**
   * A move within the day: the visit itself gets the new time, exam type and length, the way the desk does it by hand
   * (double-click, change, Save). No second visit is made and nothing is cancelled, so a stopped run can simply run again.
   */
  async function editVisit(r: PendingRequest, tabId: number, day: Appointment[], visit: Appointment) {
    const again = nextLabel(r, undefined);
    const due = visitChanges(r, visit);
    const was = r.previousAppointment;
    if (due.time && was && visit.startTime !== was.startTime) {
      throw stop('error', `This visit is at ${toEhrTime(visit.startTime)} in Eyefinity, not at ${toEhrTime(was.startTime)} where it was moved from. Nothing was changed. Check it there.`);
    }
    const start = clockOf(r.appointment.startTime);
    const minutes = due.type || due.length ? minutesOf(r.appointment) : visit.durationMinutes;
    const clash = day.find((a) => a.appointmentId !== visit.appointmentId && !a.status.some((s) => /cancel/i.test(s)) && clockOf(a.startTime) < start + minutes && clockOf(a.startTime) + a.durationMinutes > start);
    if (clash) throw stop('error', `${toEhrTime(r.appointment.startTime)} is not free any more: Eyefinity has a visit at ${toEhrTime(clash.startTime)}. Nothing was changed. Pick another time.`);
    const held = visit.note ?? '';
    const reworded = (text: string) => swapNoteLines(text, was?.notes, r.appointment.notes);
    const note = reworded(held);
    await changeVisit(r, tabId, visit.appointmentId, { ...r.appointment, startTime: visit.startTime }, {
      again,
      what: 'the change',
      type: async () => {
        // The dialog loads the visit just after it opens: only once it shows what the calendar has may anything be typed.
        await step(r.id, 'Reading the visit…');
        const loaded = (f: FormNow) =>
          !!f.type && (!visit.appointmentType || normText(f.type) === normText(visit.appointmentType)) && Number(f.durationValue || parseInt(f.duration, 10)) === visit.durationMinutes;
        let form = await readForm(tabId);
        for (let waited = 0; !loaded(form) && waited < NOTE_LOAD_MS; waited += FORM_SETTLE_STEP_MS) {
          await sleep(FORM_SETTLE_STEP_MS);
          form = await readForm(tabId);
        }
        if (!loaded(form)) throw stop('error', `The open visit is not as the calendar shows it, so nothing was changed. Check the visit in Eyefinity, then press ${again}.`);
        const text = !due.note ? null : await noteToType(r, tabId, held, reworded, again);
        const captured = (await browser.tabs.sendMessage(tabId, { type: 'CAPTURE_SCHEMA' })) as CaptureSchemaResponse;
        if (!captured.ok || captured.request.formType !== 'newAppointmentForm') throw stop('error', `Could not read the open visit. Nothing was saved. Press ${again}.`);
        const { captureId } = captured.request;
        // What the form must show at Save: the desk's changes, and the rest as it is.
        const end = start + minutes;
        const target: PendingRequest = {
          ...r,
          appointment: { ...r.appointment, type: due.type ? r.appointment.type : form.type, endTime: `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}` },
        };
        const want = toFormValues(target);
        await step(r.id, 'Changing the visit…');
        // One at a time: a new Service type brings its own Duration, which settleForm then sets again.
        for (const key of [...(due.type ? ['appointment.type'] : []), ...(due.type || due.length ? ['appointment.duration'] : []), ...(due.time ? ['appointment.startTime'] : [])]) {
          if (!want[key]) throw stop('error', `Eyefinity has no ${minutes}-minute Duration. Nothing was saved.`);
          const set = (await browser.tabs.sendMessage(tabId, { type: 'APPLY_FILL', response: { captureId, values: { [key]: want[key]! } }, overwrite: [key] })) as ApplyFillResponse | undefined;
          if (!set) throw stop('error', `Reload the Eyefinity page (F5), then press ${again}. Nothing was saved.`);
          if (!set.ok) throw stop('error', set.error);
        }
        await settleForm(tabId, target, captureId);
        if (text !== null) await typeNote(tabId, text);
        await checkForm(tabId, target);
      },
      saved: async () => {
        const now = (await readDayAfterSave(r, tabId)).find((a) => a.appointmentId === visit.appointmentId);
        if (!now) return false;
        const left = visitChanges(r, now);
        return !left.time && !left.type && !left.length && (!due.note || sameNote(now.note ?? '', note));
      },
    });
    await markScheduled(r, visit.appointmentId, ehrConfirmation(visit.confirmed));
  }

  /**
   * Reports a visit as in Eyefinity. A move with a new visit first has its old one cancelled, and is reported only once the
   * calendar shows the old one is gone.
   */
  async function markScheduled(r: PendingRequest, externalAppointmentId: string, confirmation?: 'not_confirmed' | 'confirmed') {
    if (taskKind(r) === 'move_in_ehr' && r.externalAppointmentId && externalAppointmentId !== r.externalAppointmentId) {
      const tabId = await eyefinityTabId();
      let old = await findVisit(r, tabId, r.externalAppointmentId);
      if (old) {
        // The new visit was seen on the calendar: it is never booked a second time.
        const stage = await stageOf(r.id);
        if (stage) await setStage(r.id, { ...stage, savedAt: stage.savedAt ?? Date.now() });
        const problem = await cancelOld(tabId, r, externalAppointmentId, old);
        // Whatever the page answered, the calendar decides. Eyefinity may take a moment to drop the visit.
        for (let i = 0; old && i < (problem ? 1 : CANCEL_CHECKS); i++) {
          if (i) await sleep(CANCEL_CHECK_MS);
          old = await findVisit(r, tabId, r.externalAppointmentId);
        }
        if (old) {
          throw stop(
            'info',
            `The new visit is booked for ${slotText(r.appointment)}. The old one is still in Eyefinity on ${dayLabel(old.date)} at ${toEhrTime(old.startTime)}. ${problem ? `ChartFill did not cancel it: ${problem} ` : ''}Cancel it there, then press Confirm it's moved.`,
          );
        }
      }
    }
    await step(r.id, 'Marking it done…');
    await markRequestScheduled(r.id, externalAppointmentId, r.appointment, deps, confirmation);
    await setStage(r.id, null);
  }

  /** What the open form's Service type, Duration and Time show now. Stops (nothing saved) when the form cannot be read. */
  async function readForm(tabId: number): Promise<FormNow> {
    const res = (await browser.tabs.sendMessage(tabId, { type: 'READ_APPT_FIELDS' })) as ReadApptFieldsResponse | undefined;
    if (!res) throw stop('error', 'Reload the Eyefinity page (F5), then press Try again. Nothing was saved.');
    if (!res.ok) throw stop('error', `Could not read the appointment form before saving: ${res.error} Nothing was saved. Press Try again.`);
    return res;
  }

  /** Stops, without Save, when a field shows something else than the booking wants. */
  async function checkForm(tabId: number, r: PendingRequest, now?: FormNow) {
    const bad = formDiffs(r, now ?? (await readForm(tabId)))[0];
    if (bad) throw stop('error', `${bad.title} shows ${bad.shown || 'nothing'}, not ${bad.want}, so Save was not pressed. Nothing was saved. Press Try again.`);
  }

  /**
   * After the fill, Eyefinity changes some fields by itself a moment later (a Service type brings its own default Duration).
   * Waits until two reads 300 ms apart agree (at most 3 s), sets Service type and Duration again when they differ (those
   * two only: Duration after a Service type change is Eyefinity's default, not the operator's; the Time comes from the
   * slot and is never overwritten), and stops when any of the three still differs.
   */
  async function settleForm(tabId: number, r: PendingRequest, captureId: string) {
    const settled = async (): Promise<FormNow> => {
      let prev = await readForm(tabId);
      const end = Date.now() + FORM_SETTLE_MAX_MS;
      for (;;) {
        await sleep(FORM_SETTLE_STEP_MS);
        const cur = await readForm(tabId);
        if (sameForm(prev, cur) || Date.now() >= end) return cur;
        prev = cur;
      }
    };
    const want = toFormValues(r);
    let now = await settled();
    for (const [key, title] of [['appointment.type', 'Service type'], ['appointment.duration', 'Duration']] as const) {
      if (!formDiffs(r, now).some((d) => d.key === key)) continue;
      await step(r.id, `Setting ${title} again…`);
      const again = (await browser.tabs.sendMessage(tabId, { type: 'APPLY_FILL', response: { captureId, values: { [key]: want[key]! } }, overwrite: [key] })) as ApplyFillResponse | undefined;
      if (!again) throw stop('error', 'Reload the Eyefinity page (F5), then press Try again. Nothing was saved.');
      if (!again.ok) throw stop('error', again.error);
      now = await settled();
    }
    await checkForm(tabId, r, now);
  }

  /**
   * The appointment form is complete: tick the Confirmation Status, press Eyefinity's Save once, then find the saved
   * visit on the calendar and report its id. Save is never pressed again from here: if the visit does not show up, the
   * note says so and the "filled" stage stops a second slot from being opened. Schedule appointment (on Eyefinity's
   * validation dialog) may be pressed a second time, only after the calendar showed no visit.
   */
  async function saveVisit(tabId: number, r: PendingRequest, verified: string) {
    const label = toConfirmationLabel(r);
    await step(r.id, `Setting ${label}…`);
    const conf = (await browser.tabs.sendMessage(tabId, { type: 'SET_CONFIRMATION', label })) as SetConfirmationResponse;
    if (!conf.ok) throw stop('error', `${verified}Filled. ${conf.error} Then click Save in Eyefinity and press Confirm it's saved.`);
    // Last look right before Save: what the form shows is what gets booked.
    await checkForm(tabId, r);
    await step(r.id, 'Saving in Eyefinity…');
    // On disk before the click: if the browser stops before the answer, the visit may be saved and must not be booked again.
    const beforeClick = await stageOf(r.id);
    if (beforeClick) await setStage(r.id, { ...beforeClick, pressing: Date.now() });
    const saved = (await browser.tabs.sendMessage(tabId, { type: 'PRESS_SAVE', form: 'appointment' })) as PressSaveResponse;
    // Save never clicked, or a warning is waiting for a person: nothing is saved yet. Any other failure may still have saved
    // the visit (Eyefinity can leave its dialog showing), so the calendar decides.
    if (!saved.ok && (!saved.pressed || saved.blocked)) {
      if (beforeClick) await setStage(r.id, beforeClick); // a definite answer: nothing was saved
      throw stop('error', `${saved.error} Then press Confirm it's saved.`);
    }
    // Eyefinity may have taken the Save (or the outcome is unknown): remember it, so the visit is never booked again by itself.
    const { pressing: _, ...stageNow } = (await stageOf(r.id)) ?? ({} as Partial<Stage>);
    if (stageNow.step) await setStage(r.id, { ...(stageNow as Stage), savedAt: Date.now() });
    const before = stageNow.before;
    const matcher = (day: Appointment[]) => {
      const found = savedVisit(day, r, before && { before });
      return found.ok || found.reason === 'ambiguous' ? found : undefined;
    };
    let { hit, lastError } = await pollCalendar(r, tabId, matcher);
    let lastSave = saved;
    // Eyefinity can ignore the one Schedule appointment click and leave its validation dialog up. The calendar showed no
    // visit, so nothing was booked: press Schedule appointment one more time, then look again. Only when the calendar was
    // really read (no lastError): an unread calendar proves nothing, and a second press could book twice.
    if (!hit && !lastError && !saved.ok) {
      await step(r.id, 'Pressing Schedule appointment again…');
      const again = (await browser.tabs.sendMessage(tabId, { type: 'PRESS_SCHEDULE' })) as PressSaveResponse | undefined;
      if (!again || (!again.ok && !again.pressed)) throw stop('error', `${saved.error} Then press Confirm it's saved.`);
      if (!again.ok && again.blocked) throw stop('error', `${again.error} Then press Confirm it's saved.`);
      lastSave = again;
      ({ hit, lastError } = await pollCalendar(r, tabId, matcher));
    }
    if (hit?.ok) {
      await closeLeftoverDialog(tabId);
      return await markScheduled(r, hit.appointmentId, ehrConfirmation(hit.confirmed) ?? (label === 'Confirmed' ? 'confirmed' : 'not_confirmed'));
    }
    if (hit) {
      throw stop('error', `Two new visits for ${r.patient.firstName} ${r.patient.lastName} on ${dayLabel(r.appointment.date)}. Delete the duplicate in Eyefinity, then press Confirm it's saved.`);
    }
    if (!lastSave.ok) throw stop('error', `${lastSave.error} Then press Confirm it's saved.`);
    throw stop('info', `Saved, but not on ${r.appointment.provider}'s calendar yet. Press Confirm it's saved in a moment.${lastError ? ` The last calendar read failed: ${lastError}` : ''}`);
  }

  /** Waits for the operator to save the Add New Patient form, then puts the request back in the queue by itself. */
  function stopWatching() {
    if (watch) clearInterval(watch.timer);
    watch = null;
    if (state.watching) void save({ watching: null });
  }
  function watchPatientSave(id: string, tabId: number, until = Date.now() + 10 * 60_000) {
    stopWatching();
    let renewedAt = Date.now();
    let ticking = false; // a renewal can take 30 s: never run two ticks at once
    const timer = setInterval(async () => {
      if (ticking) return;
      ticking = true;
      try {
        await tick();
      } finally {
        ticking = false;
      }
    }, 1500);
    const current = () => watch?.timer === timer;
    async function tick() {
      if (Date.now() > until) {
        stopWatching();
        await setNote(id, { kind: 'info', text: 'ChartFill stopped waiting for the new-patient form. Save it in Eyefinity, then press Continue.' });
        return void pump();
      }
      // The claim is a 10-minute lease and this watch can outlive it: renew it each minute, so no second computer can take over.
      if (Date.now() - renewedAt >= 60_000) {
        renewedAt = Date.now();
        try {
          await claimRequest(id, await clientId(), deps);
        } catch (err) {
          if (!current()) return;
          if (err instanceof ClaimRefusedError) {
            stopWatching();
            await setNote(id, { kind: 'error', text: err.message });
            return void pump(); // the rest of the queue was waiting on this watch
          }
          // Anything but a refusal (network, timeout, sign-in): the lease still has minutes left, and the next minute tries again.
        }
        if (!current()) return;
      }
      try {
        const captured = (await browser.tabs.sendMessage(tabId, { type: 'CAPTURE_SCHEMA' })) as CaptureSchemaResponse;
        if (captured.ok && captured.request.formType === 'newPatientForm') return; // still on the patient form
      } catch {
        return; // the page is reloading: wait
      }
      if (!current()) return;
      stopWatching();
      enqueueFront(id, { afterPatient: true });
    }
    watch = { id, timer };
    void save({ watching: { id, tabId, until } });
  }

  /**
   * ChartFill's own form was filled but nothing is on the calendar (which was really read, and shows no new visit for the
   * patient): close the leftover form (only when it is this booking's own slot), step the stage back so the slot is opened
   * again, and fill from the start. At most MAX_REBOOKS times per booking. Returns false when it must not (the caller then
   * stops for a person): a visit adopted from the calendar, a form for another slot, one that will not close, or the count used up.
   */
  async function rebook(r: PendingRequest, tabId: number, stage: Stage, dialog: ReadApptSlotResponse | null, opts: Parameters<typeof fill>[1]): Promise<boolean> {
    const used = stage.rebooks ?? 0;
    if (stage.adopt || used >= MAX_REBOOKS) return false;
    const filled = asFilled(r, stage);
    if (dialog?.open) {
      if (dialogSlotProblem(dialog, filled.appointment)) return false;
      await step(r.id, 'Nothing was saved. Closing the form…');
      const closed = (await browser.tabs.sendMessage(tabId, { type: 'CLOSE_APPT_DIALOG' })) as CloseApptDialogResponse | undefined;
      if (!closed?.ok) return false;
    }
    // A new patient was saved already: 'patient' keeps a second + Patient form from being opened.
    const step2: Stage['step'] = r.patient.details && !r.patient.existingPatientId ? 'patient' : 'opened';
    await setStage(r.id, { before: stage.before, step: step2, at: Date.now(), slot: { ...r.appointment }, rebooks: used + 1 });
    await step(r.id, 'Nothing was saved. Booking it again…');
    await fill(r, opts);
    return true;
  }

  const notSavedStop = (r: PendingRequest, rebooks: number) =>
    stop(
      'refill',
      rebooks >= MAX_REBOOKS
        ? `ChartFill booked this ${rebooks + 1} times and Eyefinity did not save it. Nothing is on ${r.appointment.provider}'s calendar for ${dayLabel(r.appointment.date)}. Press Try again to start over, or book it in Eyefinity yourself.`
        : `Nothing is on ${r.appointment.provider}'s calendar for ${dayLabel(r.appointment.date)}, and ChartFill could not close the form by itself. Close it in Eyefinity, then press Try again.`,
    );

  /**
   * A booking to put into the EHR. Each run looks at the page and does the next step: finds the visit already saved
   * (and reports its id), or opens the slot, searches, opens and fills the new-patient form, picks the one exact match,
   * fills the appointment, sets its Confirmation Status and presses Eyefinity's own Save (the patient form's too), then
   * reports the saved visit's id. Anything it cannot be sure of (several possible patients, a form that stays open) stops
   * and is left to the operator.
   * `chained`: this run already opened something and is filling it. `picked`: this run chose the patient row.
   * `afterPatient`: the new-patient form just closed (saved, the operator says by closing it).
   */
  async function fill(r: PendingRequest, opts: { chained?: boolean; picked?: boolean; afterPatient?: boolean } = {}): Promise<void> {
    const { chained = false, picked = false } = opts;
    const name = `${r.patient.firstName} ${r.patient.lastName}`;
    await step(r.id, 'Reading the page…');
    const tabId = await eyefinityTabId();
    const captured = (await browser.tabs.sendMessage(tabId, { type: 'CAPTURE_SCHEMA' })) as CaptureSchemaResponse;
    // The appointment form stays in the page after its dialog closes, so ask whether the dialog is really open.
    const apptOpen =
      captured.ok && captured.request.formType === 'newAppointmentForm'
        ? ((await browser.tabs.sendMessage(tabId, { type: 'READ_APPT_SLOT' })) as ReadApptSlotResponse)
        : null;
    const stage = await stageOf(r.id);
    // A dialog for another slot, left open by a booking ChartFill stopped on: close it and start this run over (once: the dialog is then gone).
    if (!chained && apptOpen?.open && stage?.step !== 'filled' && dialogSlotProblem(apptOpen, r.appointment) && (await clearStrayDialog(tabId, r.id))) {
      return await fill(r, opts);
    }
    // A patient saved by an earlier run (stage patient or later) must never get a second + Patient form.
    const afterPatient = opts.afterPatient || stage?.step === 'patient' || stage?.step === 'filled';
    // Filled before and the dialog is still open: Save may already have gone through. Never press it again from here.
    if (!chained && stage?.step === 'filled' && apptOpen?.open) {
      const filled = asFilled(r, stage); // the slot as it was filled, whatever the request says now
      const saved = savedVisit(await readDayAfterSave(filled, tabId), filled, stage);
      if (saved.ok) {
        await closeLeftoverDialog(tabId);
        return await markScheduled(filled, saved.appointmentId, ehrConfirmation(saved.confirmed));
      }
      if (saved.reason === 'ambiguous') {
        throw stop('error', `Two new visits for ${name} on ${dayLabel(filled.appointment.date)}. Delete the duplicate in Eyefinity, then try again.`);
      }
      // Eyefinity took a Save (or its outcome is unknown) and can leave its form showing after saving: the visit may show on
      // the calendar late, so it is never booked again by itself. Closing ChartFill's own form unsaves nothing.
      if (stage.savedAt) {
        if (!dialogSlotProblem(apptOpen, filled.appointment)) await closeLeftoverDialog(tabId);
        throw stop('info', 'Eyefinity accepted the save, but the visit is not on the calendar yet. Press Try again in a minute; ChartFill checks the calendar first.');
      }
      // The form is left open: if it was not saved, the person can still check it and click Save.
      if (stage.pressing) throw stop('error', PRESS_UNKNOWN);
      // The calendar was read and shows no new visit, and no Save was ever accepted: close this form and book again.
      if (await rebook(r, tabId, stage, apptOpen, opts)) return;
      throw notSavedStop(filled, stage?.rebooks ?? 0);
    }
    // No patient or appointment form open: the visit is either saved already, or the slot has not been opened yet.
    if (!captured.ok || (captured.request.formType !== 'newPatientForm' && captured.request.formType !== 'newAppointmentForm') || (apptOpen && !apptOpen.open)) {
      if (chained) throw stop('error', 'A dialog opened that ChartFill cannot fill. Close it, then press Continue.');
      const filled = asFilled(r, stage); // the slot as it was filled, whatever the request says now
      const day = await readDay(filled, tabId);
      const saved = savedVisit(day, filled, stage);
      // Nothing recorded about this booking, yet the patient has a visit at this time: it may have been booked by phone or
      // for another request, so it is reported only when the operator presses Confirm it's saved.
      if (saved.ok && !stage) {
        await setStage(r.id, filledStage(r, [], saved.appointmentId));
        throw stop(
          'info',
          `Eyefinity already has ${name} at ${toEhrTime(r.appointment.startTime)} on ${dayLabel(r.appointment.date)}. If that is this booking, press Confirm it's saved; if not, delete or move it in Eyefinity first.`,
        );
      }
      if (saved.ok) return await markScheduled(filled, saved.appointmentId, ehrConfirmation(saved.confirmed));
      if (saved.reason === 'ambiguous') {
        throw stop('error', `Two new visits for ${name} on ${dayLabel(filled.appointment.date)}. Delete the duplicate in Eyefinity, then try again.`);
      }
      // Filled before, yet nothing saved: never open a second slot on its own (that is how double bookings start).
      if (stage?.step === 'filled') {
        // Eyefinity took a Save and closed the form: the visit may show on the calendar late, so it is never booked again by itself.
        if (stage.savedAt) {
          throw stop('info', 'Eyefinity accepted the save, but the visit is not on the calendar yet. Press Try again in a minute; ChartFill checks the calendar first.');
        }
        if (stage.pressing) throw stop('error', PRESS_UNKNOWN);
        // The calendar was read and shows no new visit: nothing was saved, so book again (a few times at most).
        if (await rebook(r, tabId, stage, null, opts)) return;
        throw notSavedStop(filled, stage.rebooks ?? 0);
      }
      // Not saved: note the patient's visits that day, then open the slot the way the operator would (nothing is saved).
      await setStage(r.id, { before: stage?.before ?? patientVisitIds(day, r), step: stage?.step === 'patient' ? 'patient' : 'opened', at: Date.now(), slot: { ...r.appointment }, ...(stage?.rebooks ? { rebooks: stage.rebooks } : {}) });
      await step(r.id, `Opening ${toEhrTime(r.appointment.startTime)} slot…`);
      const opened = (await browser.tabs.sendMessage(tabId, {
        type: 'OPEN_SLOT',
        provider: r.appointment.provider,
        date: r.appointment.date,
        startTime: r.appointment.startTime,
        endTime: r.appointment.endTime,
      })) as OpenSlotResponse;
      if (!opened.ok) throw opened.retry ? new RetryStop({ kind: 'error', text: opened.error }) : stop('error', opened.error);
      return await fill(r, { chained: true, afterPatient });
    }
    const formType = captured.request.formType;
    // An appointment dialog the operator (or an earlier run) left open must be this visit's slot, or it is not filled.
    if (formType === 'newAppointmentForm') {
      const problem = apptOpen ? dialogSlotProblem(apptOpen, r.appointment) : '';
      if (problem) throw stop('error', problem);
    }
    if (formType === 'newPatientForm') {
      // Add New Patient: only for a patient the desk did not find in Eyefinity; an existing chart must not get a twin.
      if (r.patient.existingPatientId || taskKind(r) === 'move_in_ehr') throw stop('error', 'This patient is already in Eyefinity. Close this form and search for them in Add Appointment.');
      if (!r.patient.details) throw stop('error', 'No new-patient details on this booking. Ask the front desk to book it again as a new patient.');
      await step(r.id, 'Filling the patient form…');
      const filled = (await browser.tabs.sendMessage(tabId, {
        type: 'APPLY_FILL',
        response: { captureId: captured.request.captureId, values: toPatientFormValues(r) },
      })) as ApplyFillResponse;
      if (!filled.ok) throw stop('error', filled.error);
      await save({ reports: { ...state.reports, [r.id]: filled.report } });
      await setStage(r.id, { before: await visitsBefore(r, tabId), step: 'patient', at: Date.now(), slot: { ...r.appointment }, ...(stage?.rebooks ? { rebooks: stage.rebooks } : {}) });
      await step(r.id, 'Saving the new patient…');
      const savedPatient = (await browser.tabs.sendMessage(tabId, { type: 'PRESS_SAVE', form: 'patient' })) as PressSaveResponse;
      if (savedPatient.ok) return await fill(r, { afterPatient: true });
      // Not saved: the operator fixes the form and saves it; the watcher then carries on with the appointment.
      watchPatientSave(r.id, tabId);
      throw stop('error', `${savedPatient.error} ChartFill then fills the appointment.`);
    }
    // A new patient: Eyefinity unlocks "+ Patient" only after a search that found nobody. When it is unlocked, open
    // that form and fill it; until then, fall through and fill the search.
    if (r.patient.details && !r.patient.existingPatientId && !picked && !afterPatient) {
      await step(r.id, 'Opening the new-patient form…');
      const click = (await browser.tabs.sendMessage(tabId, { type: 'CLICK_NEW_PATIENT' })) as ClickNewPatientResponse;
      if (!click.ok) throw stop('error', click.error);
      if (click.state === 'clicked') return await fill(r, { chained: true });
    }
    // A patient the desk matched in Eyefinity earlier: confirm that chart is still there, under the same id, name and
    // birth date, before anything is filled.
    let verified = '';
    const existingId = r.patient.existingPatientId;
    if (existingId) {
      await step(r.id, 'Checking the patient in Eyefinity…');
      const dob = r.intake?.dateOfBirth || r.patient.dateOfBirth || '';
      const check = (await browser.tabs.sendMessage(tabId, {
        type: 'VERIFY_EHR_PATIENT',
        patient: { id: existingId, firstName: r.patient.firstName.trim(), lastName: r.patient.lastName.trim(), dateOfBirth: dob },
      })) as VerifyEhrPatientResponse;
      if (!check.ok) throw stop('error', `Could not check the patient in Eyefinity: ${check.error}`);
      if (!check.found) {
        throw stop('error', "This patient's chart changed in Eyefinity (merged, renamed or removed). Nothing was filled. Check the chart, then ask the desk to rebook.");
      }
      verified = check.mrn ? `Patient confirmed (MRN ${check.mrn}). ` : 'Patient confirmed. ';
    }
    await step(r.id, 'Filling the appointment…');
    const applied = (await browser.tabs.sendMessage(tabId, {
      type: 'APPLY_FILL',
      response: { captureId: captured.request.captureId, values: toFormValues(r) },
    })) as ApplyFillResponse;
    if (!applied.ok) throw stop('error', applied.error);
    await save({ reports: { ...state.reports, [r.id]: applied.report } });
    // The service type stays disabled until a patient is chosen, so a first fill only reaches the patient search.
    const waiting = applied.report.results.some((x) => x.status === 'notReady');
    // The search is filled: press Search. Nobody found + a new patient -> open and fill the new-patient form.
    // Exactly this person -> choose them. Anyone else found -> stop; picking the patient is the operator's call.
    if (waiting && !picked) {
      await step(r.id, 'Searching patient…');
      const searched = (await browser.tabs.sendMessage(tabId, { type: 'CLICK_SEARCH' })) as ClickSearchResponse;
      if (searched.ok && searched.found === 0 && r.patient.details && !existingId) {
        // Right after the new-patient form closed, nobody found means it was not saved: never open a second form on its own.
        if (afterPatient) throw stop('error', `Eyefinity still finds no ${name}, so the new patient was not saved. Add them with + Patient, save, then press Continue.`);
        await step(r.id, 'Opening the new-patient form…');
        const click = (await browser.tabs.sendMessage(tabId, { type: 'CLICK_NEW_PATIENT' })) as ClickNewPatientResponse;
        if (click.ok && click.state === 'clicked') return await fill(r, { chained: true });
        throw stop('error', click.ok ? 'Nobody found, but + Patient is not available. Press + Patient in Eyefinity, then press Continue.' : click.error);
      }
      if (searched.ok && searched.found === 1) {
        const dob = r.intake?.dateOfBirth || r.patient.dateOfBirth || '';
        if (exactRow(searched.rows, { last: r.patient.lastName, first: r.patient.firstName, dob }) === 0) {
          await step(r.id, 'Choosing the patient…');
          const chose = (await browser.tabs.sendMessage(tabId, {
            type: 'SELECT_PATIENT_ROW',
            want: { last: r.patient.lastName, first: r.patient.firstName, dob },
          })) as SelectPatientRowResponse;
          if (!chose.ok) throw stop('error', chose.error);
          return await fill(r, { chained: true, picked: true });
        }
      }
      if (searched.ok && searched.found > 0) {
        throw stop(
          'info',
          `Eyefinity found ${searched.found} possible ${searched.found === 1 ? 'match' : 'matches'}. Pick the right patient${r.patient.details && !existingId ? ' (or + Patient if none is them)' : ''}, then press Continue.`,
        );
      }
      if (!searched.ok) throw stop('error', searched.error);
    }
    if (!waiting) {
      await setStage(r.id, filledStage(r, await visitsBefore(r, tabId), undefined, (await stageOf(r.id))?.rebooks));
      // A field that did not take its value is never saved over. The stage is already 'filled', so the visit the operator
      // saves by hand is found, and no second slot is opened.
      const unset = unsetField(r, applied.report);
      if (unset) throw stop('error', unset);
      await settleForm(tabId, r, captured.request.captureId);
      return await saveVisit(tabId, r, verified);
    }
    throw stop(
      'info',
      `${verified}Patient search filled. ${r.patient.details && !existingId ? 'If nobody is found, press Continue to open the new-patient form.' : 'Pick the patient, then press Continue.'}`,
    );
  }

  /**
   * A visit already in Eyefinity is behind: staff decided its Confirmation Status after it went in (the card arrived and was
   * checked, or was sent back), or the Follow up note changed. Opens that visit by its Eyefinity id, does whichever is due,
   * presses Save once, then reads the visit back.
   */
  async function confirmTask(r: PendingRequest) {
    const label = toConfirmationLabel(r);
    const want = label === 'Confirmed';
    const again = nextLabel(r, undefined);
    const confirmDue = confirmationDue(r);
    const noteDue = noteBehind(r);
    if (!confirmDue && !noteDue) return;
    const note = r.verificationNote ?? '';
    await step(r.id, 'Reading the page…');
    const tabId = await eyefinityTabId();
    const visitNow = async () => (await readDay(r, tabId)).find((a) => a.appointmentId === r.externalAppointmentId);
    const report = async () => {
      await step(r.id, 'Marking it done…');
      if (confirmDue) await markEhrConfirmation(r.id, want ? 'confirmed' : 'not_confirmed', deps);
      if (noteDue) await markVisitNote(r.id, note, deps);
    };
    const gone = () => stop('error', `This visit is not on ${slotText(r.appointment)} in Eyefinity any more. Check it there.`);
    const visit = await visitNow();
    if (!visit) throw gone();
    const setRadio = confirmDue && visit.confirmed !== want; // already so: set by hand, or a lost reply
    // The note as the calendar has it now; nothing to type when it already says what it should.
    let held = '';
    let writeNote = false;
    if (noteDue) {
      const found = await findVisit(r, tabId, visit.appointmentId);
      if (!found) throw gone();
      held = found.note ?? '';
      writeNote = !sameNote(composeNote(held, r.noteInEhr, note), held);
    }
    if (!setRadio && !writeNote) return await report();
    await step(r.id, 'Opening the visit…');
    const opened = (await browser.tabs.sendMessage(tabId, { type: 'OPEN_VISIT', appointmentId: visit.appointmentId })) as OpenVisitResponse;
    if (!opened.ok) throw stop('error', opened.error);
    let pressed = false;
    try {
      // The dialog must be this visit's: same provider, day and time.
      const slot = (await browser.tabs.sendMessage(tabId, { type: 'READ_APPT_SLOT' })) as ReadApptSlotResponse;
      const problem = dialogSlotProblem(slot, r.appointment);
      if (problem) throw stop('error', problem);
      const text = writeNote ? await noteToType(r, tabId, held, (now) => composeNote(now, r.noteInEhr, note), again) : '';
      if (setRadio) {
        await step(r.id, `Setting ${label}…`);
        const conf = (await browser.tabs.sendMessage(tabId, { type: 'SET_CONFIRMATION', label })) as SetConfirmationResponse;
        if (!conf.ok) throw stop('error', writeNote ? `${conf.error} Nothing was saved. Then press ${again}.` : `${conf.error} Then click Save in Eyefinity and press ${again}.`);
      }
      if (writeNote) {
        await step(r.id, 'Writing the note…');
        const set = (await browser.tabs.sendMessage(tabId, { type: 'VISIT_NOTE', set: text })) as VisitNoteResponse | undefined;
        if (!set?.ok || !sameNote(set.value, text)) throw stop('error', `Eyefinity did not take the note. Nothing was saved. Press ${again}.`);
      }
      await step(r.id, 'Saving in Eyefinity…');
      const saved = (await browser.tabs.sendMessage(tabId, { type: 'PRESS_SAVE', form: 'appointment' })) as PressSaveResponse;
      pressed = saved.ok || saved.pressed;
      if (!saved.ok && (!saved.pressed || saved.blocked)) throw stop('error', `${saved.error} Then press ${again}.`);
      const radioTaken = (day: Appointment[]) => {
        const after = day.find((a) => a.appointmentId === r.externalAppointmentId);
        // An event that does not carry the flag cannot be read back: the closed dialog after Save is the answer then.
        return after && (after.confirmed === want || after.confirmed === undefined) ? true : undefined;
      };
      const block = noteBlock(note);
      const { hit, lastError } = writeNote
        ? await pollAfterSave(async () => {
            if (setRadio && !radioTaken(await readDayAfterSave(r, tabId))) return undefined;
            const after = await findVisit(r, tabId, visit.appointmentId);
            const there = after?.note ?? '';
            return after && (block ? hasBlock(there, block) : !hasBlock(there, noteBlock(r.noteInEhr))) ? true : undefined;
          })
        : await pollCalendar(r, tabId, radioTaken);
      if (hit) {
        await closeLeftoverDialog(tabId);
        return await report();
      }
      if (!saved.ok) throw stop('error', `${saved.error} Then press ${again}.`);
      throw stop('info', `Saved, but Eyefinity does not show ${writeNote ? 'the note' : label} yet. Press ${again} in a moment.${lastError ? ` The last calendar read failed: ${lastError}` : ''}`);
    } catch (err) {
      // With a note typed or about to be: nothing half-done stays open. After Save, the dialog is left for a person.
      if (writeNote && !pressed) await closeLeftoverDialog(tabId);
      throw err;
    }
  }

  /**
   * The whole Appointment Note to type into the open dialog. The dialog loads the visit's details just after it opens, so it
   * must first show the note the calendar holds: nothing is ever written over a note that had not loaded.
   */
  async function noteToType(r: PendingRequest, tabId: number, held: string, compose: (current: string) => string, again: string): Promise<string> {
    await step(r.id, 'Reading the note…');
    const read = async () => {
      const box = (await browser.tabs.sendMessage(tabId, { type: 'VISIT_NOTE' })) as VisitNoteResponse | undefined;
      if (!box) throw stop('error', `Reload the Eyefinity page (F5), then press ${again}. Nothing was saved.`);
      if (!box.ok) throw stop('error', `${box.error} Nothing was saved.`);
      return box;
    };
    // A blank box proves nothing about having loaded: give a note the calendar does not have the time to show up.
    if (!held) await sleep(BLANK_NOTE_WAIT_MS);
    let box = await read();
    for (let waited = 0; !sameNote(box.value, held) && waited < NOTE_LOAD_MS; waited += FORM_SETTLE_STEP_MS) {
      await sleep(FORM_SETTLE_STEP_MS);
      box = await read();
    }
    if (!sameNote(box.value, held)) {
      throw stop('error', `The Appointment Note in the open visit is not the one on the calendar, so nothing was written. Check the visit in Eyefinity, then press ${again}.`);
    }
    const text = compose(box.value);
    if (box.maxLength > 0 && text.length > box.maxLength) {
      throw stop('error', `Eyefinity takes ${box.maxLength} characters in the Appointment Note and this would be ${text.length}. Nothing was saved. Shorten the note, then press ${again}.`);
    }
    return text;
  }

  /**
   * Where a visit is now, by its Eyefinity id, over every day from today (or the earliest of the request's old and new days)
   * to 90 days after the latest of them and every provider: a visit moved to another day or provider is still booked. A
   * cancelled one is not. Stops with the reason when the read failed, so "gone" is never claimed from a partial read.
   */
  async function findVisit(r: PendingRequest, tabId: number, appointmentId: string): Promise<{ date: string; startTime: string; note?: string } | null> {
    await step(r.id, 'Looking for the visit in Eyefinity…');
    const days = [clinicDayKey(new Date()), r.appointment.date, ...(r.previousAppointment ? [r.previousAppointment.date] : [])].sort();
    const from = days[0]!;
    const last = parseDateKey(days[days.length - 1]!)!;
    const to = toDateKey(new Date(last.getFullYear(), last.getMonth(), last.getDate() + FIND_VISIT_DAYS));
    const res = (await browser.tabs.sendMessage(tabId, { type: 'FIND_VISIT', appointmentId, from, to })) as FindVisitResponse | undefined;
    if (!res) throw stop('error', 'Reload the Eyefinity page (F5), then try again.');
    if (!res.ok) throw stop('error', `Could not look for the visit in Eyefinity: ${res.error}`);
    return res.found;
  }

  /** A cancel task: the operator cancels the visit in Eyefinity; this checks the calendar and reports it. */
  async function checkTask(r: PendingRequest) {
    await step(r.id, 'Reading the page…');
    const tabId = await eyefinityTabId();
    const day = await readDay(r, tabId);
    if (stillBooked(day, r)) throw stop('info', `Still on the calendar. Cancel the ${slotText(r.appointment)} visit in Eyefinity, then press Confirm it's cancelled.`);
    // Moved in Eyefinity to another day or provider, the visit is not on this calendar but is still booked.
    if (r.externalAppointmentId) {
      const there = await findVisit(r, tabId, r.externalAppointmentId);
      if (there) throw stop('error', `This visit is still in Eyefinity on ${dayLabel(there.date)} at ${toEhrTime(there.startTime)}. Cancel it there, then press Confirm it's cancelled.`);
    }
    // Cancelled halfway through a move: the new visit ChartFill booked may be in Eyefinity too.
    const stage = await stageOf(r.id);
    const slot = stage?.slot;
    if (slot && (slot.date !== r.appointment.date || slot.startTime !== r.appointment.startTime || slot.provider !== r.appointment.provider)) {
      const moved = { ...r, appointment: slot };
      const others = (await readDay(moved, tabId)).filter((a) => a.appointmentId !== r.externalAppointmentId);
      const booked = savedVisit(others, moved, stage);
      if (booked.ok) {
        const visit = others.find((a) => a.appointmentId === booked.appointmentId)!;
        throw stop('error', `The new visit booked for the move is in Eyefinity on ${dayLabel(visit.date)} at ${toEhrTime(visit.startTime)}. Cancel it there too, then press Confirm it's cancelled.`);
      }
      if (booked.reason === 'ambiguous') {
        throw stop('error', `Two new visits for ${r.patient.firstName} ${r.patient.lastName} on ${dayLabel(slot.date)}. Cancel them in Eyefinity, then press Confirm it's cancelled.`);
      }
    }
    await step(r.id, 'Marking it done…');
    await markRequestCancelled(r.id, deps);
    await setStage(r.id, null);
  }

  /** Takes the service's lease on a booking, so no second computer books it too. */
  async function claim(r: PendingRequest, opts: { afterPatient?: boolean }) {
    await step(r.id, 'Checking no other computer is booking it…');
    await claimRequest(r.id, await clientId(), deps);
    if (!opts.afterPatient) stopWatching();
  }

  /**
   * A move. Within the visit's day (or an exam type change only) the visit itself is changed (editVisit). To another day,
   * ChartFill books the new time as it books any visit, and only then is the old visit marked with its new date and
   * cancelled (markScheduled). Stopped halfway, the patient has two visits, never none.
   */
  async function moveTask(r: PendingRequest, opts: { afterPatient?: boolean }) {
    await step(r.id, 'Reading the page…');
    const tabId = await eyefinityTabId();
    const stage = await stageOf(r.id);
    // With the Add Appointment dialog open a booking is in progress, and the calendar cannot be switched under it.
    const dialog = (await browser.tabs.sendMessage(tabId, { type: 'READ_APPT_SLOT' })) as ReadApptSlotResponse | undefined;
    if (!dialog?.open) {
      const day = await readDay(r, tabId);
      const moved = findMovedAppointment(day, r);
      const here = day.find((a) => a.appointmentId === r.externalAppointmentId && !a.status.some((s) => /cancel/i.test(s)));
      const due = here && visitChanges(r, here);
      // Unless a new visit may have been booked for this move already: then that one is finished below.
      if (here && due && (due.time || due.type || due.length || due.note) && stage?.step !== 'filled') {
        await claim(r, opts);
        return await editVisit(r, tabId, day, here);
      }
      // Moved by hand: the old visit itself is at the new time.
      if (moved.ok && moved.appointmentId === r.externalAppointmentId) {
        const twin = findSavedAppointment(day.filter((a) => a.appointmentId !== r.externalAppointmentId), r);
        if (twin.ok || twin.reason === 'ambiguous') {
          throw stop('error', `Two visits for ${r.patient.firstName} ${r.patient.lastName} at ${toEhrTime(r.appointment.startTime)}. Delete the duplicate in Eyefinity, then press ${nextLabel(r, stage)}.`);
        }
        // Booked at another time before the desk changed its mind (perhaps back to the old time): that visit must go first.
        const filled = asFilled(r, stage);
        if (filled !== r && (filled.appointment.date !== r.appointment.date || filled.appointment.startTime !== r.appointment.startTime)) {
          const extra = savedVisit(await readDay(filled, tabId), filled, stage);
          if (extra.ok || extra.reason === 'ambiguous') {
            throw stop('error', `ChartFill booked ${slotText(filled.appointment)} before the time was changed, and that visit is still in Eyefinity. Cancel it there, then press ${nextLabel(r, stage)}.`);
          }
        }
        stopWatching();
        return await markScheduled(r, moved.appointmentId, ehrConfirmation(moved.confirmed));
      }
    }
    // Its own day, but a dialog hides the calendar: booking a second visit would be wrong, and the dialog is not ChartFill's to close.
    else if (stage?.step !== 'filled' && r.previousAppointment?.date === r.appointment.date && r.previousAppointment.provider === r.appointment.provider) {
      throw stop('error', `A visit is open in Eyefinity. Save or close it, then press ${nextLabel(r, stage)}.`);
    }
    await claim(r, opts);
    // The visits noted before an unfinished try on another day say nothing about this one.
    if (stage && stage.step !== 'filled' && stage.slot && stage.slot.date !== r.appointment.date) await setStage(r.id, null);
    // The new visit carries the old one's note as Eyefinity has it now.
    const old = r.externalAppointmentId ? await findVisit(r, tabId, r.externalAppointmentId) : null;
    // Nothing booked yet and nothing left to move (cancelled there, or moved a moment ago and still listed): booking would add a visit.
    if (r.externalAppointmentId && !old && !stage) {
      throw stop('error', 'The visit to move is not in Eyefinity any more, so nothing was booked. If the patient still needs this time, cancel this move and book it as a new appointment.');
    }
    // The patient has a chart already: without the new-patient details, that form is never opened.
    const { details: _, ...patient } = r.patient;
    await fill({ ...r, patient, ...(old?.note ? { ehrNote: swapNoteLines(old.note, r.previousAppointment?.notes, r.appointment.notes) } : {}) }, opts);
  }

  // Options for the next run of a request, set by the patient-form watcher.
  const runOpts = new Map<string, { afterPatient?: boolean }>();

  /** Runs one request's task and keeps its step-by-step trace in the run log (storage.session, so patient names in its notes never reach the disk), newest first, for diagnosing live failures. */
  async function runOne(id: string): Promise<boolean> {
    const startedAt = Date.now();
    trace = { id, steps: [] };
    let done = false;
    let thrown: string | undefined;
    try {
      done = await runTask(id);
      return done;
    } catch (err) {
      thrown = friendly(err);
      throw err;
    } finally {
      const steps = trace.steps;
      trace = null;
      const retry = !done && !thrown ? state.retries[id] : undefined;
      const note = thrown ?? retry?.text ?? state.notes[id]?.text;
      const outcome = done ? 'done' : thrown ? 'error' : retry ? 'retry' : (state.notes[id]?.kind ?? 'error');
      try {
        const old = ((await browser.storage.session.get(RUN_LOG_KEY))[RUN_LOG_KEY] as unknown[] | undefined) ?? [];
        await browser.storage.session.set({ [RUN_LOG_KEY]: [{ id, startedAt, endedAt: Date.now(), outcome, ...(note ? { note } : {}), steps }, ...old].slice(0, RUN_LOG_KEEP) });
      } catch {
        // The log is only a diagnostic aid.
      }
    }
  }

  /**
   * The request is gone from the list. Nothing to do for it, unless ChartFill already pressed Save: that visit stays in
   * Eyefinity, so it is reported with the request as it was, and the service turns a request cancelled meanwhile into a
   * cancel task for the desk. A visit that is not on the calendar needs nothing: the stage is forgotten.
   */
  async function reportGone(id: string): Promise<boolean> {
    const stage = await stageOf(id);
    if (stage?.step !== 'filled' || !stage.request) return true;
    const r = stage.request as unknown as PendingRequest; // the patient's name and the slot: all that finding the visit uses
    try {
      const tabId = await eyefinityTabId();
      const saved = savedVisit(await readDay(r, tabId), r, stage);
      if (saved.ok) await markScheduled(r, saved.appointmentId, ehrConfirmation(saved.confirmed));
      else if (saved.reason === 'ambiguous') {
        throw stop('error', `Two new visits for ${r.patient.firstName} ${r.patient.lastName} on ${dayLabel(r.appointment.date)}. Delete the duplicate in Eyefinity, then try again.`);
      } else await setStage(id, null);
      return true;
    } catch (err) {
      await setNote(id, err instanceof Stop ? err.note : { kind: 'error', text: friendly(err) });
      return false;
    }
  }

  async function queueNote(id: string) {
    const r = (await listPendingRequests(deps)).find((x) => x.id === id);
    if (r && taskKind(r) === 'confirm_in_ehr' && noteBehind(r) && !state.queue.includes(id)) await save({ queue: [...state.queue, id] });
  }

  /** Runs one request's task; true when it is done in Eyefinity and reported. */
  async function runTask(id: string): Promise<boolean> {
    await setNote(id, null);
    await step(id, 'Getting the booking…');
    const r = (await listPendingRequests(deps)).find((x) => x.id === id);
    if (!r) {
      await setRetry(id, null);
      return await reportGone(id);
    }
    const count = state.retries[id]?.count ?? 0;
    const opts = runOpts.get(id) ?? {};
    runOpts.delete(id);
    try {
      const kind = taskKind(r);
      if (kind === 'approved') {
        await claim(r, opts);
        await fill(r, opts);
      } else if (kind === 'move_in_ehr') {
        await moveTask(r, opts);
      } else {
        stopWatching();
        await (kind === 'confirm_in_ehr' ? confirmTask(r) : checkTask(r));
      }
      const reports = { ...state.reports };
      delete reports[id];
      await save({ reports });
      await setRetry(id, null);
      // A note typed on Follow up while this was being booked: the visit is there now, so it is written next. The note task
      // is another kind, so this happens once per finished booking and cannot loop.
      if (kind === 'approved' || kind === 'move_in_ehr') await queueNote(id).catch((err) => console.warn('ChartFill: could not look for a note to write', err));
      // Seven days are synced often, 90 only hourly: without this the web app would list the old visit for up to an hour.
      if (kind === 'move_in_ehr') await api.enqueueSync(true);
      return true;
    } catch (err) {
      const text = err instanceof Stop ? err.note.text : friendly(err);
      if (err instanceof RetryStop && count < RETRY_WAITS.length) {
        await setRetry(id, { count: count + 1, at: Date.now() + RETRY_WAITS[count]!, text });
        await setNote(id, null);
        return false;
      }
      await setRetry(id, null);
      const tries = count + 1;
      const again = err instanceof RetryStop ? nextLabel(r, await stageOf(id)) : '';
      const note: Note = err instanceof Stop ? err.note : { kind: 'error', text };
      await setNote(id, err instanceof RetryStop ? { kind: 'error', text: `${text} ChartFill tried ${tries} times; press ${again} to try again.` } : inMoveWords(note, r, await stageOf(id)));
      return false;
    }
  }

  let transientSyncs = 0; // "page not answering" results in a row since the last sent sync
  /** One sync turn. A skipped turn (booking in progress, no calendar) is not a failure: the last result stays as it was. */
  async function syncCalendar(daysAhead = SYNC_DAYS_AHEAD) {
    let outcome: SyncOutcome;
    try {
      outcome = await runSync(Boolean(state.watching), daysAhead);
    } catch (err) {
      outcome = { kind: 'failed', text: err instanceof Error ? err.message : String(err) };
    }
    const refused =
      outcome.kind === 'sent' && outcome.refused
        ? `${outcome.refused} ${outcome.refused === 1 ? 'visit was' : 'visits were'} refused by the server and not saved.`
        : undefined;
    const result = (ok: boolean, text?: string) => ({ at: Date.now(), ok, ...(text ? { text } : {}) });
    // The hourly wide sync keeps its own result, so it never changes the status of the 5-minute one; the next hour tries again.
    if (daysAhead !== SYNC_DAYS_AHEAD) {
      if (outcome.kind === 'sent') await save({ lastWideSync: result(true, refused) });
      else if (outcome.kind === 'failed') await save({ lastWideSync: result(false, outcome.text) });
      return;
    }
    if (outcome.kind === 'sent') {
      transientSyncs = 0;
      await save({ lastSync: result(true, refused), syncWait: null });
    } else if (outcome.kind === 'failed' && outcome.transient && ++transientSyncs === 1) {
      // The first "page not answering" in a row is often a page still loading: wait, and try once more soon. The alarm is the safety net.
      await save({ syncWait: 'Waiting for the Eyefinity page to load.' });
      setTimeout(() => void api.enqueueSync(), SYNC_RETRY_MS);
    } else if (outcome.kind === 'failed') await save({ lastSync: { at: Date.now(), ok: false, text: outcome.text }, syncWait: null });
    else await save({ syncWait: outcome.reason });
  }

  async function pump() {
    await load();
    if (pumping) return;
    pumping = true;
    try {
      while (state.queue.length && !watch) {
        const [id, ...rest] = state.queue;
        if (isSyncJob(id)) {
          await save({ queue: rest, busy: { id: id!, step: 'Syncing the calendar…' } });
          await syncCalendar(id === SYNC_WIDE_JOB ? WIDE_DAYS_AHEAD : SYNC_DAYS_AHEAD);
          await save({ busy: null });
          continue;
        }
        if (id === PATIENT_JOB) {
          await save({ queue: rest, busy: { id, step: 'Updating patient details…' } });
          // A failure leaves the changes waiting on the service: the next turn tries again.
          await writePatients().catch((err) => console.warn('ChartFill: patient details were not written:', err));
          await save({ busy: null });
          continue;
        }
        await save({ queue: rest, busy: { id: id!, step: 'Getting the booking…' } });
        let done = false;
        try {
          done = await runOne(id!);
        } catch (err) {
          await setNote(id!, { kind: 'error', text: friendly(err) });
        }
        await save({ busy: null });
        // Done: back to the tab it came from (the web app). Anything left for a person: stay on Eyefinity, where it is.
        const back = returnTabs.get(id!);
        returnTabs.delete(id!);
        if (done && back !== undefined) {
          const tab = await browser.tabs.update(back, { active: true }).catch(() => undefined);
          if (tab?.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
        }
      }
    } finally {
      pumping = false;
    }
  }

  function enqueueFront(id: string, opts: { afterPatient?: boolean }) {
    runOpts.set(id, opts);
    void load().then(async () => {
      await save({ queue: [id, ...state.queue.filter((x) => x !== id)] });
      await pump();
    });
  }

  const api = {
    /** Puts a request in line (once) and starts working if idle. `refill` forgets how far it got, so it starts over. */
    async enqueue(id: string, opts: { returnTabId?: number; refill?: boolean } = {}) {
      await load();
      if (opts.returnTabId !== undefined) returnTabs.set(id, opts.returnTabId);
      if (opts.refill) await setStage(id, null);
      await setRetry(id, null); // a person started it: a fresh count
      if (state.busy?.id !== id && !state.queue.includes(id)) await save({ queue: [...state.queue, id] });
      void pump();
    },
    /** Puts the calendar sync at the back of the line, unless it is already waiting or running. */
    async enqueuePatientUpdates(): Promise<void> {
      await load();
      if (state.busy?.id !== PATIENT_JOB && !state.queue.includes(PATIENT_JOB)) await save({ queue: [...state.queue, PATIENT_JOB] });
      void pump();
    },
    async enqueueSync(wide = false) {
      await load();
      const job = wide ? SYNC_WIDE_JOB : SYNC_JOB;
      if (state.busy?.id !== job && !state.queue.includes(job)) await save({ queue: [...state.queue, job] });
      void pump();
    },
    /** Where a request stands, for the web app. */
    async status(id: string): Promise<{ state: 'queued' | 'working' | 'stopped' | 'none'; text?: string; retryAt?: number }> {
      await load();
      if (isSyncJob(id)) return { state: 'none' };
      if (state.busy?.id === id) return { state: 'working', text: state.busy.step };
      if (state.queue.includes(id)) return { state: 'queued' };
      if (state.retries[id]) {
        return { state: 'working', text: 'Eyefinity was not ready, so ChartFill will try again by itself in a moment.', retryAt: state.retries[id].at };
      }
      if (state.watching?.id === id) return { state: 'stopped', text: 'Waiting for the new patient to be saved in Eyefinity.' };
      const note = state.notes[id];
      return note ? { state: 'stopped', text: note.text } : { state: 'none' };
    },
    /**
     * Abandons a half-done booking: closes Eyefinity's open Add Appointment dialog without saving and forgets how far the
     * run got. Never cancels the patient's request, and never discards a visit that was saved in Eyefinity.
     */
    async stop(id: string): Promise<void> {
      await load();
      if (pumping || state.busy) throw new Error('ChartFill is busy with a task. Wait for it to finish, then press Stop this booking again.');
      pumping = true; // nothing else starts while this runs
      try {
        const retries = { ...state.retries };
        delete retries[id];
        await save({ queue: state.queue.filter((x) => x !== id), busy: { id, step: 'Stopping…' }, retries });
        if (watch?.id === id) stopWatching();
        try {
          const r = (await listPendingRequests(deps)).find((x) => x.id === id);
          if (!r) {
            await setStage(id, null);
            return await setNote(id, null);
          }
          const stage = await stageOf(id);
          const tabId = await eyefinityTabId();
          const closed = (await browser.tabs.sendMessage(tabId, { type: 'CLOSE_APPT_DIALOG' })) as CloseApptDialogResponse | undefined;
          if (!closed) return await setNote(id, { kind: 'error', text: 'Reload the Eyefinity page (F5), then try again.' });
          if (!closed.ok) return await setNote(id, { kind: 'error', text: closed.error });
          const filled = asFilled(r, stage);
          const day = await readDay(filled, tabId);
          const saved = savedVisit(day, filled, stage);
          if (saved.ok) {
            // With no recorded `before`, the patient's other visits that day are what was there before this one.
            const before = stage?.before ?? patientVisitIds(day, filled).filter((v) => v !== saved.appointmentId);
            await setStage(id, { ...filledStage(filled, before), ...(stage?.adopt ? { adopt: stage.adopt } : {}) });
            return await setNote(id, { kind: 'info', text: `This visit is saved in Eyefinity, so it was not stopped. Press ${nextLabel(r, await stageOf(id))}.` });
          }
          if (saved.reason === 'ambiguous') {
            return await setNote(id, {
              kind: 'error',
              text: `Two new visits for ${r.patient.firstName} ${r.patient.lastName} on ${dayLabel(r.appointment.date)}. Delete the duplicate in Eyefinity, then try again.`,
            });
          }
          await setStage(id, null);
          const reports = { ...state.reports };
          delete reports[id];
          await save({ reports });
          await setNote(id, { kind: 'info', text: 'Stopped. Nothing was saved in Eyefinity. Start it again when ready.' });
        } catch (err) {
          await setNote(id, { kind: 'error', text: friendly(err) });
        }
      } finally {
        await save({ busy: null });
        pumping = false;
        void pump();
      }
    },
    /**
     * Every minute (the background's alarm): renews the 10-minute claim of each booking this computer holds a stage for, so a
     * run that stops waiting for a person does not let another computer claim and book it too. A request being run now claims
     * it itself, and a watched patient form renews its own. Another computer holding it is told to the operator; any other
     * failure is left for the next minute.
     */
    async renewHeldClaims(): Promise<void> {
      await load();
      const cutoff = Date.now() - HELD_STAGE_MS;
      for (const [id, stage] of Object.entries(await stages())) {
        if (stage.at <= cutoff || state.busy?.id === id || state.watching?.id === id) continue;
        try {
          await claimRequest(id, await clientId(), deps);
        } catch (err) {
          if (err instanceof ClaimRefusedError) {
            let now: PendingRequest | undefined;
            try {
              now = (await listPendingRequests(deps)).find((x) => x.id === id);
            } catch {
              // Not known: the warning stands.
            }
            // A move the desk cancelled halfway keeps its stage for the cancel check, whose own note must not be replaced.
            if (now && taskKind(now) === 'cancel_in_ehr') continue;
            const note: Note = { kind: 'error', text: 'ChartFill could not keep this booking: another computer took it, or it changed in the web app. Check Eyefinity for a duplicate, then press Continue.' };
            await setNote(id, now ? inMoveWords(note, now, stage) : note);
          }
        }
      }
    },
    /** Every minute: puts the bookings whose retry time has come back in line. Their try count is kept. */
    async retryDue(): Promise<void> {
      await load();
      const due = Object.entries(state.retries)
        .filter(([id, x]) => x.at <= Date.now() && state.busy?.id !== id && !state.queue.includes(id))
        .map(([id]) => id);
      if (due.length) await save({ queue: [...state.queue, ...due] });
      void pump();
    },
    /** After a restart of the background: carry on with what was waiting. */
    resume: () => void pump(),
    clearStrayDialog,
  };
  return api;
}
