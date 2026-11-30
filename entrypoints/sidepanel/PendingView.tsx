import { useEffect, useRef, useState } from 'react';
import type {
  ApplyFillResponse,
  CaptureSchemaResponse,
  CheckCalendarResponse,
  FetchPendingRequestsResponse,
  FillReport,
  ClickNewPatientResponse,
  ClickSearchResponse,
  SelectPatientRowResponse,
  MarkRequestCancelledResponse,
  MarkRequestScheduledResponse,
  OpenSlotResponse,
  ReadApptSlotResponse,
  ReadDayResponse,
  VerifyEhrPatientResponse,
} from '@/src/messages';
import { isShortcutMessage } from '@/src/messages';
import { exactRow } from '@/src/patientSearch/pickRow';
import { dialogSlotProblem } from '@/src/calendar/openSlot';
import {
  findMovedAppointment,
  findSavedAppointment,
  patientVisitIds,
  stillBooked,
  toEhrTime,
  toFormValues,
  toPatientFormValues,
  type PendingRequest,
} from '@/src/appointments/pendingRequests';
import type { Appointment } from '@/src/appointments/appointments';
import type { Settings } from '@/src/settings/settings';
import { FieldReport } from './ResultRow';
import { showEyefinity, type Connection } from './connection';
import { Chip, Icon, Keys } from './ui';
import { setFilling, useSyncing } from './syncGate';

async function getActiveTabId(): Promise<number> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error('No active tab.');
  return tab.id;
}

function friendly(err: unknown): string {
  if (err instanceof Error && /Receiving end/i.test(err.message)) {
    return 'Eyefinity needs a reload. Open Appointments > Calendar, press F5, then try again.';
  }
  return err instanceof Error ? err.message : String(err);
}

type Note = { kind: 'info' | 'error' | 'refill'; text: string };

/**
 * How far a booking got, kept across panel closes (ids and times only, no patient data). `before` is the patient's
 * visits on that day before the slot was opened, so the saved one is told apart from any other; `step` says what was
 * last filled, so a press after a dialog closed without Save never opens a second slot on its own.
 */
type Stage = { before: string[]; step: 'opened' | 'patient' | 'filled'; at: number };
const STAGES_KEY = 'chartfill.pendingStages';
const STAGE_DAYS = 14;
/** Set once the first-run checklist has been completed; after that the header line reports any problem. */
const FIRST_RUN_KEY = 'chartfill.firstRunDone';

async function loadStages(): Promise<Record<string, Stage>> {
  const stored = (await browser.storage.local.get(STAGES_KEY))[STAGES_KEY] as Record<string, Stage> | undefined;
  const cutoff = Date.now() - STAGE_DAYS * 86_400_000;
  return Object.fromEntries(Object.entries(stored ?? {}).filter(([, s]) => s.at > cutoff));
}

// Names arrive in capitals from the EHR; show them as names.
const titleCase = (n: string) => n.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const kindOf = (r: PendingRequest) => r.status ?? 'approved';
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const dayLabel = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};
const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const t = new Date(y, m - 1, d + n);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};
const dayHeading = (ymd: string) => {
  if (ymd === today()) return `Today, ${dayLabel(ymd)}`;
  if (ymd === addDays(today(), 1)) return `Tomorrow, ${dayLabel(ymd)}`;
  if (ymd === addDays(today(), -1)) return `Yesterday, ${dayLabel(ymd)}`;
  return dayLabel(ymd);
};
const slotText = (s: { date: string; startTime: string; provider: string }) => `${dayLabel(s.date)} ${toEhrTime(s.startTime)} (${s.provider})`;

/** The one button on a card: a verb naming what it gets done. Messages below name the same words. */
function nextLabel(r: PendingRequest, stage: Stage | undefined): string {
  const kind = kindOf(r);
  if (kind === 'move_in_ehr') return "Confirm it's moved";
  if (kind === 'cancel_in_ehr') return "Confirm it's cancelled";
  if (stage?.step === 'filled') return "Confirm it's saved";
  return stage ? 'Continue' : 'Open slot and fill';
}

/** Slot opened → Filled → Saved, for a booking going into Eyefinity. Each step also says done / now in words. */
function Progress({ stage }: { stage: Stage | undefined }) {
  const at = !stage ? 0 : stage.step === 'filled' ? 2 : 1;
  const steps = ['Slot opened', 'Filled', 'Saved'];
  return (
    <ol className="progress" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s} className={i < at ? 'done' : i === at ? 'now' : undefined} aria-current={i === at ? 'step' : undefined}>
          <span>
            {i < at && <Icon name="check" size={12} />} {s}
            <span className="sr">{i < at ? ' (done)' : i === at ? ' (next)' : ''}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** First run: the three things the Eyefinity tasks tab needs, each with the button that does it. */
function Checklist({ conn, onSettings }: { conn: Connection; onSettings: () => void }) {
  const items = [
    { done: conn.server, what: 'Connect the server', fix: 'Open Settings', act: onSettings },
    { done: conn.signedIn, what: 'Sign in with the front-desk code', fix: 'Open Settings', act: onSettings },
    { done: conn.eyefinity === 'calendar', what: 'Open Appointments > Calendar in Eyefinity', fix: conn.eyefinity === 'closed' ? 'Open Eyefinity' : 'Show Eyefinity', act: () => void showEyefinity(conn.eyefinityTabId) },
  ];
  return (
    <section className="checklist" aria-label="Set up ChartFill">
      <h2>Set up ChartFill</h2>
      <p className="hint">Three steps, once. Then bookings from the desk appear here.</p>
      <ol>
        {items.map((it, i) => (
          <li key={it.what} className={it.done ? 'done' : undefined}>
            <span className="mark" aria-hidden="true">{it.done ? <Icon name="check" size={13} /> : i + 1}</span>
            <span className="what">
              {it.what}
              <span className="sr">{it.done ? ' (done)' : ' (to do)'}</span>
            </span>
            {!it.done && <button onClick={it.act}>{it.fix}</button>}
          </li>
        ))}
      </ol>
    </section>
  );
}

function PendingView({ settings, conn, onCount, onSettings }: { settings: Settings; conn: Connection; onCount: (n: number) => void; onSettings: () => void }) {
  const [requests, setRequests] = useState<PendingRequest[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pageProblems, setPageProblems] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  // What the running press is doing right now, shown on its card instead of a bare "Working…".
  const [busyStep, setBusyStep] = useState('');
  const [currentId, setCurrentId] = useState<string | null>(null);
  const syncing = useSyncing(); // the calendar is being read for the server: wait a moment before touching it
  const [pickedDay, setPickedDay] = useState<string | null>(null); // the day the desk chose; else the default
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [reports, setReports] = useState<Record<string, FillReport>>({});
  const [stages, setStages] = useState<Record<string, Stage>>({});
  const [shortcut, setShortcut] = useState('Alt+Shift+N');
  const [firstRunDone, setFirstRunDone] = useState<boolean | null>(null);
  const stagesRef = useRef(stages);
  stagesRef.current = stages;
  const busyRef = useRef(busyId);
  busyRef.current = busyId;

  const configured = Boolean(settings.appointmentsUrl);
  const say = (id: string, note: Note | null) =>
    setNotes((n) => {
      const next = { ...n };
      if (note) next[id] = note;
      else delete next[id];
      return next;
    });

  // The key the operator really has (it can be changed at chrome://extensions/shortcuts).
  useEffect(() => {
    browser.commands.getAll().then((all) => {
      const key = all.find((c) => c.name === 'next-step')?.shortcut;
      if (key) setShortcut(key);
    }, () => undefined);
    browser.storage.local.get(FIRST_RUN_KEY).then((s) => setFirstRunDone(Boolean(s[FIRST_RUN_KEY])), () => setFirstRunDone(true));
  }, []);

  const allSet = conn.server && conn.signedIn && conn.eyefinity === 'calendar';
  useEffect(() => {
    if (allSet && firstRunDone === false) {
      setFirstRunDone(true);
      void browser.storage.local.set({ [FIRST_RUN_KEY]: true });
    }
  }, [allSet, firstRunDone]);

  // The auto-sync waits while a step is running.
  useEffect(() => {
    setFilling(busyId !== null);
    return () => setFilling(false);
  }, [busyId]);

  // The shortcut acts on the highlighted visit, so it must be one on the day shown.
  useEffect(() => {
    const day = pickedDay ?? today();
    const onDay = requests?.filter((r) => r.appointment.date === day) ?? [];
    if (!onDay.some((r) => r.id === currentId)) setCurrentId(onDay[0]?.id ?? null); // none on this day: the shortcut has no target
  }, [requests, pickedDay, currentId]);

  // The count on the tab is the day shown, so it matches the list.
  useEffect(() => {
    if (requests) onCount(requests.filter((r) => r.appointment.date === (pickedDay ?? today())).length);
  }, [requests, pickedDay, onCount]);

  async function setStage(id: string, stage: Stage | null) {
    const next = { ...stagesRef.current };
    if (stage) next[id] = stage;
    else delete next[id];
    stagesRef.current = next;
    setStages(next);
    await browser.storage.local.set({ [STAGES_KEY]: next });
  }

  async function load() {
    setLoadError(null);
    setLoading(true);
    try {
      const res = (await browser.runtime.sendMessage({ type: 'FETCH_PENDING_REQUESTS' })) as FetchPendingRequestsResponse;
      if (!res.ok) return setLoadError(res.error);
      setRequests(res.requests);
      // The highlighted visit (the shortcut's target) stays put while it is still listed, else the first one.
      setCurrentId((cur) => (cur && res.requests.some((r) => r.id === cur) ? cur : (res.requests[0]?.id ?? null)));
    } catch (err) {
      setLoadError(friendly(err));
    } finally {
      setLoading(false);
    }
    // Is the calendar page still built the way this expects? Quietly skipped when no Eyefinity tab is in front.
    try {
      const check = (await browser.tabs.sendMessage(await getActiveTabId(), { type: 'CHECK_CALENDAR' })) as CheckCalendarResponse | undefined;
      setPageProblems(check?.ok ? check.problems : []);
    } catch {
      setPageProblems([]);
    }
  }

  useEffect(() => {
    if (!configured) return;
    void loadStages().then((s) => {
      stagesRef.current = s;
      setStages(s);
    });
    void load();
    // New bookings, moves and cancels show up on their own; never while a step is running.
    const timer = setInterval(() => {
      if (!busyRef.current) void load();
    }, 60_000);
    return () => clearInterval(timer);
  }, [configured]);

  /** Done with a visit: drop it, forget its stage, and highlight the next one in time order. */
  function finished(r: PendingRequest) {
    void setStage(r.id, null);
    setRequests((list) => {
      const rest = list?.filter((x) => x.id !== r.id) ?? null;
      const at = list?.findIndex((x) => x.id === r.id) ?? -1;
      setCurrentId(rest && rest.length ? (rest[Math.min(Math.max(at, 0), rest.length - 1)]?.id ?? null) : null);
      return rest;
    });
  }

  /** One provider's day, read from the Eyefinity calendar. The provider is picked in the Resource box first. */
  async function readDay(tabId: number, provider: string, date: string): Promise<Appointment[]> {
    setBusyStep(`Reading ${provider}'s calendar…`);
    const day = (await browser.tabs.sendMessage(tabId, { type: 'READ_DAY', date, provider, switchProvider: true })) as ReadDayResponse | undefined;
    if (!day) throw new Error('Reload the Eyefinity page (F5), then try again.');
    if (!day.ok) throw new Error(day.error);
    return day.appointments;
  }

  async function markScheduled(r: PendingRequest, externalAppointmentId: string): Promise<boolean> {
    setBusyStep('Marking it done…');
    const done = (await browser.runtime.sendMessage({ type: 'MARK_REQUEST_SCHEDULED', id: r.id, externalAppointmentId })) as MarkRequestScheduledResponse;
    if (!done.ok) {
      say(r.id, { kind: 'error', text: done.error });
      return false;
    }
    finished(r);
    return true;
  }

  // Waits for the operator to save the Add New Patient form, then carries on with the appointment by itself.
  const watchRef = useRef<{ id: string; timer: ReturnType<typeof setInterval> } | null>(null);
  function stopWatching() {
    if (watchRef.current) clearInterval(watchRef.current.timer);
    watchRef.current = null;
  }
  function watchPatientSave(r: PendingRequest) {
    stopWatching();
    const until = Date.now() + 10 * 60_000;
    const timer = setInterval(async () => {
      if (Date.now() > until) return stopWatching();
      if (busyRef.current) return;
      try {
        const captured = (await browser.tabs.sendMessage(await getActiveTabId(), { type: 'CAPTURE_SCHEMA' })) as CaptureSchemaResponse;
        if (captured.ok && captured.request.formType === 'newPatientForm') return; // still on the patient form
      } catch {
        return; // another tab in front: wait
      }
      stopWatching();
      void fill(r, { afterPatient: true });
    }, 1500);
    watchRef.current = { id: r.id, timer };
  }
  useEffect(() => stopWatching, []);

  /**
   * A booking to put into the EHR. Each press looks at the page and does the next step: finds the visit already saved
   * (and reports its id), or opens the slot, searches, opens and fills the new-patient form, picks the one exact match,
   * and fills the appointment. The operator reviews and clicks Eyefinity's own Save.
   * `chained`: this press already opened something and is filling it. `picked`: this press chose the patient row.
   * `afterPatient`: the new-patient form just closed (saved, the operator says by closing it).
   */
  async function fill(r: PendingRequest, opts: { chained?: boolean; picked?: boolean; afterPatient?: boolean } = {}) {
    const { chained = false, picked = false, afterPatient = false } = opts;
    const name = `${r.patient.firstName} ${r.patient.lastName}`;
    if (!chained) stopWatching();
    setBusyId(r.id);
    setBusyStep('Reading the page…');
    setCurrentId(r.id);
    say(r.id, null);
    try {
      const tabId = await getActiveTabId();
      const captured = (await browser.tabs.sendMessage(tabId, { type: 'CAPTURE_SCHEMA' })) as CaptureSchemaResponse;
      // The appointment form stays in the page after its dialog closes, so ask whether the dialog is really open.
      const apptOpen =
        captured.ok && captured.request.formType === 'newAppointmentForm'
          ? ((await browser.tabs.sendMessage(tabId, { type: 'READ_APPT_SLOT' })) as ReadApptSlotResponse)
          : null;
      // No patient or appointment form open: the visit is either saved already, or the slot has not been opened yet.
      if (!captured.ok || (captured.request.formType !== 'newPatientForm' && captured.request.formType !== 'newAppointmentForm') || (apptOpen && !apptOpen.open)) {
        if (chained) return say(r.id, { kind: 'error', text: 'A dialog opened that ChartFill cannot fill. Close it, then press Continue.' });
        const stage = stagesRef.current[r.id];
        const day = await readDay(tabId, r.appointment.provider, r.appointment.date);
        const saved = findSavedAppointment(day, r, stage?.before);
        if (saved.ok) {
          await markScheduled(r, saved.appointmentId);
          return;
        }
        if (saved.reason === 'ambiguous') {
          return say(r.id, { kind: 'error', text: `Two new visits for ${name} on ${dayLabel(r.appointment.date)}. Delete the duplicate in Eyefinity, then try again.` });
        }
        // Filled before, yet nothing saved: never open a second slot on its own (that is how double bookings start).
        if (stage?.step === 'filled') {
          return say(r.id, {
            kind: 'refill',
            text: `Not on ${r.appointment.provider}'s calendar for ${dayLabel(r.appointment.date)}. Saved at another time? Move it to ${toEhrTime(r.appointment.startTime)}, then Confirm it's saved. Not saved? Fill again.`,
          });
        }
        // Not saved: note the patient's visits that day, then open the slot the way the operator would (nothing is saved).
        await setStage(r.id, { before: stage?.before ?? patientVisitIds(day, r), step: 'opened', at: Date.now() });
        setBusyStep(`Opening ${toEhrTime(r.appointment.startTime)} slot…`);
        const opened = (await browser.tabs.sendMessage(tabId, {
          type: 'OPEN_SLOT',
          provider: r.appointment.provider,
          date: r.appointment.date,
          startTime: r.appointment.startTime,
        })) as OpenSlotResponse;
        if (!opened.ok) return say(r.id, { kind: 'error', text: opened.error });
        return await fill(r, { chained: true, afterPatient });
      }
      const formType = captured.request.formType;
      // An appointment dialog the operator (or an earlier press) left open must be this visit's slot, or it is not filled.
      if (formType === 'newAppointmentForm') {
        const problem = apptOpen ? dialogSlotProblem(apptOpen, r.appointment) : '';
        if (problem) return say(r.id, { kind: 'error', text: problem });
      }
      if (formType === 'newPatientForm') {
        // Add New Patient: only for a patient the desk did not find in Eyefinity. The operator reviews it and clicks
        // Eyefinity's own Save; a patient is never created from here, and an existing chart must not get a twin.
        if (r.patient.existingPatientId) {
          return say(r.id, {
            kind: 'error',
            text: 'This patient is already in Eyefinity. Close this form and search for them in Add Appointment.',
          });
        }
        if (!r.patient.details) {
          return say(r.id, {
            kind: 'error',
            text: 'No new-patient details on this booking. Ask the front desk to book it again as a new patient.',
          });
        }
        setBusyStep('Filling the patient form…');
        const filled = (await browser.tabs.sendMessage(tabId, {
          type: 'APPLY_FILL',
          response: { captureId: captured.request.captureId, values: toPatientFormValues(r) },
        })) as ApplyFillResponse;
        if (!filled.ok) return say(r.id, { kind: 'error', text: filled.error });
        setReports((p) => ({ ...p, [r.id]: filled.report }));
        await setStage(r.id, { before: stagesRef.current[r.id]?.before ?? [], step: 'patient', at: Date.now() });
        watchPatientSave(r);
        return say(r.id, {
          kind: 'info',
          text: 'Patient form filled. Check it (ZIP, City and State too), then click Save in Eyefinity. ChartFill then fills the appointment.',
        });
      }
      // A new patient: Eyefinity unlocks "+ Patient" only after a search that found nobody. When it is unlocked, open
      // that form and fill it; until then, fall through and fill the search so the operator can run it.
      if (r.patient.details && !r.patient.existingPatientId && !picked && !afterPatient) {
        setBusyStep('Opening the new-patient form…');
        const click = (await browser.tabs.sendMessage(tabId, { type: 'CLICK_NEW_PATIENT' })) as ClickNewPatientResponse;
        if (!click.ok) return say(r.id, { kind: 'error', text: click.error });
        if (click.state === 'clicked') return await fill(r, { chained: true });
      }
      // A patient the desk matched in Eyefinity earlier: confirm that chart is still there, under the same id, name and
      // birth date, before anything is filled. Read-only; the operator still picks the patient in Eyefinity.
      let verified = '';
      const existingId = r.patient.existingPatientId;
      if (existingId) {
        setBusyStep('Checking the patient in Eyefinity…');
        const dob = r.intake?.dateOfBirth || r.patient.dateOfBirth || '';
        const check = (await browser.tabs.sendMessage(tabId, {
          type: 'VERIFY_EHR_PATIENT',
          patient: { id: existingId, firstName: r.patient.firstName.trim(), lastName: r.patient.lastName.trim(), dateOfBirth: dob },
        })) as VerifyEhrPatientResponse;
        if (!check.ok) return say(r.id, { kind: 'error', text: `Could not check the patient in Eyefinity: ${check.error}` });
        if (!check.found) {
          return say(r.id, {
            kind: 'error',
            text: "This patient's chart changed in Eyefinity (merged, renamed or removed). Nothing was filled. Check the chart, then ask the desk to rebook.",
          });
        }
        verified = check.mrn ? `Patient confirmed (MRN ${check.mrn}). ` : 'Patient confirmed. ';
      }
      setBusyStep('Filling the appointment…');
      const applied = (await browser.tabs.sendMessage(tabId, {
        type: 'APPLY_FILL',
        response: { captureId: captured.request.captureId, values: toFormValues(r) },
      })) as ApplyFillResponse;
      if (!applied.ok) return say(r.id, { kind: 'error', text: applied.error });
      setReports((p) => ({ ...p, [r.id]: applied.report }));
      // The service type stays disabled until a patient is chosen, so a first Fill only reaches the patient search.
      const waiting = applied.report.results.some((x) => x.status === 'notReady');
      // The search is filled: press Search for the operator. Nobody found + a new patient -> open and fill the new-patient
      // form. Anyone found -> stop; picking the patient (or deciding none is them) is the operator's call.
      if (waiting && !picked) {
        setBusyStep('Searching patient…');
        const searched = (await browser.tabs.sendMessage(tabId, { type: 'CLICK_SEARCH' })) as ClickSearchResponse;
        if (searched.ok && searched.found === 0 && r.patient.details && !existingId) {
          // Right after the new-patient form closed, nobody found means it was not saved: never open a second form on its own.
          if (afterPatient) {
            return say(r.id, { kind: 'error', text: `Eyefinity still finds no ${name}, so the new patient was not saved. Add them with + Patient, save, then press Continue.` });
          }
          setBusyStep('Opening the new-patient form…');
          const click = (await browser.tabs.sendMessage(tabId, { type: 'CLICK_NEW_PATIENT' })) as ClickNewPatientResponse;
          if (click.ok && click.state === 'clicked') return await fill(r, { chained: true });
          return say(r.id, { kind: 'error', text: click.ok ? 'Nobody found, but + Patient is not available. Press + Patient in Eyefinity, then press Continue.' : click.error });
        }
        // Exactly one result and it is this person (name and birth date identical): choose it, then fill the rest.
        if (searched.ok && searched.found === 1) {
          const dob = r.intake?.dateOfBirth || r.patient.dateOfBirth || '';
          if (exactRow(searched.rows, { last: r.patient.lastName, first: r.patient.firstName, dob }) === 0) {
            setBusyStep('Choosing the patient…');
            const chose = (await browser.tabs.sendMessage(tabId, { type: 'SELECT_PATIENT_ROW' })) as SelectPatientRowResponse;
            if (!chose.ok) return say(r.id, { kind: 'error', text: chose.error });
            return await fill(r, { chained: true, picked: true });
          }
        }
        if (searched.ok && searched.found > 0) {
          return say(r.id, {
            kind: 'info',
            text: `Eyefinity found ${searched.found} possible ${searched.found === 1 ? 'match' : 'matches'}. Pick the right patient${r.patient.details && !existingId ? ' (or + Patient if none is them)' : ''}, then press Continue.`,
          });
        }
        if (!searched.ok) return say(r.id, { kind: 'error', text: searched.error });
      }
      if (!waiting) await setStage(r.id, { before: stagesRef.current[r.id]?.before ?? [], step: 'filled', at: Date.now() });
      say(r.id, {
        kind: 'info',
        text: waiting
          ? `${verified}Patient search filled. ${
              r.patient.details && !existingId
                ? 'If nobody is found, press Continue to open the new-patient form.'
                : 'Pick the patient, then press Continue.'
            }`
          : `${verified}Filled. Check it, click Save in Eyefinity, then press Confirm it's saved.`,
      });
    } catch (err) {
      say(r.id, { kind: 'error', text: friendly(err) });
    } finally {
      setBusyId(null);
      setBusyStep('');
    }
  }

  /** A move or cancel task: the operator changes the visit in Eyefinity; this checks the calendar and reports it. */
  async function checkTask(r: PendingRequest) {
    stopWatching();
    setBusyId(r.id);
    setBusyStep('Reading the page…');
    setCurrentId(r.id);
    say(r.id, null);
    try {
      const tabId = await getActiveTabId();
      const day = await readDay(tabId, r.appointment.provider, r.appointment.date);
      if (kindOf(r) === 'move_in_ehr') {
        const moved = findMovedAppointment(day, r);
        if (moved.ok) {
          await markScheduled(r, moved.appointmentId);
          return;
        }
        return say(r.id, {
          kind: moved.reason === 'ambiguous' ? 'error' : 'info',
          text:
            moved.reason === 'ambiguous'
              ? `Two visits for ${r.patient.firstName} ${r.patient.lastName} at ${toEhrTime(r.appointment.startTime)}. Delete the duplicate in Eyefinity, then press Confirm it's moved.`
              : `Not moved yet. In Eyefinity, move it${r.previousAppointment ? ` from ${slotText(r.previousAppointment)}` : ''} to ${slotText(r.appointment)}, save, then press Confirm it's moved.`,
        });
      }
      if (stillBooked(day, r)) {
        return say(r.id, { kind: 'info', text: `Still on the calendar. Cancel the ${slotText(r.appointment)} visit in Eyefinity, then press Confirm it's cancelled.` });
      }
      setBusyStep('Marking it done…');
      const done = (await browser.runtime.sendMessage({ type: 'MARK_REQUEST_CANCELLED', id: r.id })) as MarkRequestCancelledResponse;
      if (!done.ok) return say(r.id, { kind: 'error', text: done.error });
      finished(r);
    } catch (err) {
      say(r.id, { kind: 'error', text: friendly(err) });
    } finally {
      setBusyId(null);
      setBusyStep('');
    }
  }

  const run = (r: PendingRequest) => (kindOf(r) === 'approved' ? fill(r) : checkTask(r));

  // The keyboard shortcut (Alt+Shift+N by default) runs the highlighted visit's next step.
  const runRef = useRef<() => void>(() => undefined);
  runRef.current = () => {
    const r = requests?.find((x) => x.id === currentId);
    if (r && !busyId && !syncing) void run(r);
  };
  useEffect(() => {
    const onMessage = (m: unknown) => {
      if (isShortcutMessage(m)) runRef.current();
    };
    browser.runtime.onMessage.addListener(onMessage);
    return () => browser.runtime.onMessage.removeListener(onMessage);
  }, []);

  if (!conn.ready || firstRunDone === null) {
    return (
      <div className="state-box" aria-live="polite">
        <span className="spinner" aria-hidden="true" />
        <p>Checking the connection…</p>
      </div>
    );
  }
  // First run, or not set up: the checklist until all three steps are done once; after that, a plain signed-out state.
  if (firstRunDone === false && !allSet) return <Checklist conn={conn} onSettings={onSettings} />;
  if (!configured || !conn.signedIn) {
    return (
      <div className="state-box">
        <Icon name="lock" size={24} />
        <h2>{configured ? 'Signed out' : 'No server set'}</h2>
        <p>{configured ? 'Sign in with the front-desk code to see the appointments waiting for Eyefinity.' : 'Add the server address in Settings, then sign in.'}</p>
        <button className="primary" onClick={onSettings}>{configured ? 'Sign in' : 'Open Settings'}</button>
      </div>
    );
  }

  const day = pickedDay ?? today(); // one day at a time: today until the desk uses the arrows
  const dayRequests = requests?.filter((r) => r.appointment.date === day) ?? [];
  const elsewhere = (requests?.length ?? 0) - dayRequests.length;
  function chooseDay(d: string) {
    setPickedDay(d);
    // The shortcut acts on the highlighted visit, so it moves to the first one of the chosen day.
    setCurrentId(requests?.find((r) => r.appointment.date === d)?.id ?? null);
  }

  return (
    <section className="pending-day" aria-label="Appointments waiting for Eyefinity">
      {requests && requests.length > 0 && (
        <div className="pending-top">
          <div className="daynav" role="group" aria-label="Choose day">
            <button type="button" aria-label="Previous day" onClick={() => chooseDay(addDays(day, -1))}><Icon name="left" size={16} /></button>
            <button type="button" aria-label="Next day" onClick={() => chooseDay(addDays(day, 1))}><Icon name="chevron" size={16} /></button>
            <h2 className="daylabel" aria-live="polite">{dayHeading(day)}</h2>
          </div>
          <span className="top-actions">
            {day !== today() && <button type="button" onClick={() => chooseDay(today())}>Today</button>}
            <button onClick={() => void load()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          </span>
        </div>
      )}
      {pageProblems.length > 0 && (
        <div className="warn-text" role="alert">
          <Icon name="alert" size={18} />
          <div>
            <strong>Eyefinity has changed, so ChartFill may fill it wrong.</strong>
            <ul>{pageProblems.map((p) => <li key={p}>{p}</li>)}</ul>
            Do this visit by hand and tell your ChartFill contact. Nothing was filled.
          </div>
        </div>
      )}
      {loadError && (
        <div className="err-box" role="alert">
          <span>{loadError}</span>
          <button className="secondary" onClick={() => void load()} disabled={loading}>Try again</button>
        </div>
      )}
      {!requests && !loadError && (
        <div className="state-box" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <p>Loading appointments…</p>
        </div>
      )}
      {requests && requests.length === 0 && (
        <div className="state-box good">
          <Icon name="check-circle" size={24} />
          <h2>Nothing waiting for Eyefinity</h2>
          <p>New bookings, moves and cancels from the desk appear here within a minute.</p>
          <button onClick={() => void load()} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
        </div>
      )}
      {requests && requests.length > 0 && dayRequests.length === 0 && (
        <p className="hint">Nothing for this day.{elsewhere > 0 ? ` ${elsewhere} on other days. Use the arrows.` : ''}</p>
      )}
      {dayRequests.length > 0 && (
        <div className="pending-day">
          {dayRequests
            .map((r) => {
              const report = reports[r.id];
              const note = notes[r.id];
              const stage = stages[r.id];
              const kind = kindOf(r);
              const current = r.id === currentId;
              const busy = busyId === r.id;
              return (
                <div key={r.id} className={current ? 'card current' : 'card'} aria-current={current ? 'true' : undefined} onClick={() => setCurrentId(r.id)}>
                  <div className="when">
                    <span className="time num">
                      {toEhrTime(r.appointment.startTime)} <small>to {toEhrTime(r.appointment.endTime)}</small>
                    </span>
                    {kind === 'move_in_ehr' && <Chip kind="warn" icon="alert">Move in Eyefinity</Chip>}
                    {kind === 'cancel_in_ehr' && <Chip kind="warn" icon="alert">Cancel in Eyefinity</Chip>}
                  </div>
                  <div className="name">{titleCase(`${r.patient.firstName} ${r.patient.lastName}`)}</div>
                  <div className="what">{r.appointment.type} · {r.appointment.provider}</div>
                  {kind === 'approved' && stage && <Progress stage={stage} />}
                  {kind === 'move_in_ehr' && r.previousAppointment && (
                    <div className="hint">Still at {slotText(r.previousAppointment)} in Eyefinity. Move it, save, then confirm.</div>
                  )}
                  {kind === 'cancel_in_ehr' && <div className="hint">Cancelled by the desk. Cancel it in Eyefinity, then confirm.</div>}
                  <div className="row">
                    <button className="primary" disabled={busyId !== null || syncing} onClick={() => void run(r)}>{syncing ? 'Syncing the calendar…' : nextLabel(r, stage)}</button>
                    {note?.kind === 'refill' && (
                      <button disabled={busyId !== null} onClick={() => void setStage(r.id, null).then(() => fill(r))}>
                        Fill again
                      </button>
                    )}
                    {current && !busy && <Keys shortcut={shortcut} />}
                  </div>
                  {busy && (
                    <p className="busy-step" aria-live="polite">
                      <span className="spinner" aria-hidden="true" />
                      {busyStep || 'Working…'}
                    </p>
                  )}
                  {note && (
                    <p className={note.kind === 'info' ? 'hint' : 'error'} role={note.kind === 'info' ? undefined : 'alert'}>
                      {note.kind !== 'info' && <Icon name="alert" size={18} />}
                      {note.text}
                    </p>
                  )}
                  {report && <FieldReport report={report} />}
                </div>
              );
            })}
        </div>
      )}
    </section>
  );
}

export default PendingView;
