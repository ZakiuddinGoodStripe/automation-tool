import { useEffect, useRef, useState } from 'react';
import type { CheckCalendarResponse, FetchPendingRequestsResponse, StopEhrTaskResponse } from '@/src/messages';
import { isShortcutMessage } from '@/src/messages';
import { confirmationDue, nearestDay, noteBehind, taskKind, toConfirmationLabel, toEhrTime, type PendingRequest } from '@/src/appointments/pendingRequests';
import { nextLabel } from '@/src/ehrRunner/runner';
import { EMPTY_RUN_STATE, readRunState, RUN_STATE_KEY, STAGES_KEY, isSyncJob, type RunState, type Stage } from '@/src/ehrRunner/runState';
import type { Settings } from '@/src/settings/settings';
import { FieldReport } from './ResultRow';
import { connectWebapp, showEyefinity, type Connection } from './connection';
import ExamsToWrite from './ExamsToWrite';
import { Chip, Icon, Keys } from './ui';

async function getActiveTabId(): Promise<number> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error('No active tab.');
  return tab.id;
}

function friendly(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Set once the first-run checklist has been completed; after that the header line reports any problem. */
const FIRST_RUN_KEY = 'chartfill.firstRunDone';

// Names arrive in capitals from the EHR; show them as names.
const titleCase = (n: string) => n.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const kindOf = taskKind;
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
    { done: conn.signedIn, what: 'Sign in to the Dr. Priya web app to connect ChartFill', fix: undefined as string | undefined, act: undefined as (() => void) | undefined },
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
            {!it.done && it.fix && <button onClick={it.act}>{it.fix}</button>}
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
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [pickedDay, setPickedDay] = useState<string | null>(null); // the day the desk chose; else the default
  // The background runner does the work in Eyefinity (panel open or not); this shows what it is doing.
  const [run, setRun] = useState<RunState>(EMPTY_RUN_STATE);
  const [stages, setStages] = useState<Record<string, Stage>>({});
  const [shortcut, setShortcut] = useState('Alt+Shift+N');
  const [firstRunDone, setFirstRunDone] = useState<boolean | null>(null);
  const busyId = run.busy?.id ?? null;
  const busyRef = useRef(busyId);
  busyRef.current = busyId;

  const configured = Boolean(settings.appointmentsUrl);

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
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (!configured) return;
    void load();
    // New bookings, moves and cancels show up on their own; never while a step is running.
    const timer = setInterval(() => {
      if (!busyRef.current) void load();
    }, 60_000);
    return () => clearInterval(timer);
  }, [configured]);

  // Follow the runner and the booking stages as the background changes them.
  useEffect(() => {
    void readRunState().then(setRun);
    void browser.storage.local.get(STAGES_KEY).then((s) => setStages((s[STAGES_KEY] as Record<string, Stage> | undefined) ?? {}));
    const onChange = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && changes[RUN_STATE_KEY]) setRun({ ...EMPTY_RUN_STATE, ...(changes[RUN_STATE_KEY].newValue as RunState | undefined) });
      if (area === 'local' && changes[STAGES_KEY]) setStages((changes[STAGES_KEY].newValue as Record<string, Stage> | undefined) ?? {});
    };
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, []);

  // A run started: show its day and card. A run ended: reload the list (done ones drop off).
  const lastBusy = useRef<string | null>(null);
  useEffect(() => {
    if (busyId && !isSyncJob(busyId) && busyId !== lastBusy.current) {
      setCurrentId(busyId);
      const r = requests?.find((x) => x.id === busyId);
      if (r) setPickedDay(r.appointment.date);
    }
    if (!busyId && lastBusy.current) void loadRef.current();
    lastBusy.current = busyId;
  }, [busyId, requests]);

  const start = (r: PendingRequest, refill = false) => void browser.runtime.sendMessage({ type: 'RUN_EHR_TASK', id: r.id, refill });

  // The runner puts its own reasons on the card; only a refusal (it is busy) comes back here, and shows in the panel's error box.
  const stopBooking = async (r: PendingRequest) => {
    const res = (await browser.runtime.sendMessage({ type: 'STOP_EHR_TASK', id: r.id })) as StopEhrTaskResponse | undefined;
    if (res && !res.ok) setLoadError(res.error);
  };

  // The keyboard shortcut (Alt+Shift+N by default) runs the highlighted visit's next step.
  const runRef = useRef<() => void>(() => undefined);
  runRef.current = () => {
    const r = requests?.find((x) => x.id === currentId);
    if (r && !busyId) start(r);
  };
  useEffect(() => {
    const onMessage = (m: unknown) => {
      if (isShortcutMessage(m)) runRef.current();
      return undefined;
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
        <h2>{configured ? 'Not connected' : 'No server set'}</h2>
        <p>{configured ? 'Sign in to the Dr. Priya web app to connect ChartFill.' : 'Add the server address in Settings, then connect.'}</p>
        {!configured && <button className="primary" onClick={onSettings}>Open Settings</button>}
        {configured && conn.webappTab && <button className="primary" onClick={() => void connectWebapp()}>Connect</button>}
      </div>
    );
  }

  const day = pickedDay ?? today(); // one day at a time: today until the desk uses the arrows
  const dayRequests = requests?.filter((r) => r.appointment.date === day) ?? [];
  const elsewhere = (requests?.length ?? 0) - dayRequests.length;
  const otherDay = nearestDay(requests?.map((r) => r.appointment.date) ?? [], day); // where the empty day's button goes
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
            Do these by hand until it is fixed, and tell your ChartFill contact. Nothing was filled.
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
        <p className="hint">
          Nothing for this day.{elsewhere > 0 ? ` ${elsewhere} on other days.` : ''}
          {otherDay && <> <button type="button" className="link" onClick={() => chooseDay(otherDay)}>Go to {dayHeading(otherDay)}</button></>}
        </p>
      )}
      {isSyncJob(busyId) && dayRequests.length > 0 && (
        <p className="busy-step" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          {run.busy?.step || 'Sending the Eyefinity calendar…'} The buttons work again when it is done.
        </p>
      )}
      {dayRequests.length > 0 && (
        <div className="pending-day">
          {dayRequests
            .map((r) => {
              const report = run.reports[r.id];
              const note = run.notes[r.id];
              const stage = stages[r.id];
              const kind = kindOf(r);
              const noteOnly = kind === 'confirm_in_ehr' && !confirmationDue(r) && noteBehind(r);
              const current = r.id === currentId;
              const busy = busyId === r.id;
              const queued = run.queue.includes(r.id);
              const retry = run.retries[r.id];
              return (
                <div key={r.id} className={current ? 'card current' : 'card'} aria-current={current ? 'true' : undefined} onClick={() => setCurrentId(r.id)} onFocus={() => setCurrentId(r.id)}>
                  <div className="when">
                    <span className="time num">
                      {toEhrTime(r.appointment.startTime)} <small>to {toEhrTime(r.appointment.endTime)}</small>
                    </span>
                    {kind === 'move_in_ehr' && <Chip kind="warn" icon="alert">Move in Eyefinity</Chip>}
                    {kind === 'cancel_in_ehr' && <Chip kind="warn" icon="alert">Cancel in Eyefinity</Chip>}
                    {kind === 'confirm_in_ehr' && <Chip kind="warn" icon="alert">{noteOnly ? 'Note for Eyefinity' : `${toConfirmationLabel(r)} in Eyefinity`}</Chip>}
                  </div>
                  <div className="name">{titleCase(`${r.patient.firstName} ${r.patient.lastName}`)}</div>
                  <div className="what">{r.appointment.type} · {r.appointment.provider}</div>
                  {(kind === 'approved' || kind === 'move_in_ehr') && stage && <Progress stage={stage} />}
                  {kind === 'move_in_ehr' && r.previousAppointment && (
                    <div className="hint">Still at {slotText(r.previousAppointment)}. {r.previousAppointment.date === r.appointment.date ? 'ChartFill changes this visit.' : 'ChartFill books the new day, then cancels the old visit.'}</div>
                  )}
                  {kind === 'cancel_in_ehr' && <div className="hint">Cancelled by the desk. Cancel it in Eyefinity, then confirm.</div>}
                  {kind === 'confirm_in_ehr' && !noteOnly && <div className="hint">The desk set this visit {toConfirmationLabel(r)}. Eyefinity still shows the other status.{noteBehind(r) && ' The Follow up note is written with it.'}</div>}
                  {noteOnly && <div className="hint">The Follow up note changed. The visit's Appointment Note in Eyefinity does not have it yet.</div>}
                  <div className="row">
                    <button className="primary" disabled={busyId !== null} onClick={() => start(r)}>{nextLabel(r, stage)}</button>
                    {note?.kind === 'refill' && (
                      <button disabled={busyId !== null} onClick={() => start(r, true)}>
                        Fill again
                      </button>
                    )}
                    {(kind === 'approved' || kind === 'move_in_ehr') && stage && (
                      <button disabled={busyId !== null} onClick={() => void stopBooking(r)}>
                        Stop this booking
                      </button>
                    )}
                    {current && !busy && <Keys shortcut={shortcut} />}
                  </div>
                  {busy && (
                    <p className="busy-step" aria-live="polite">
                      <span className="spinner" aria-hidden="true" />
                      {run.busy?.step || `${nextLabel(r, stage)}…`}
                    </p>
                  )}
                  {queued && !busy && <p className="hint">Waiting its turn in Eyefinity…</p>}
                  {retry && !queued && !busy && (
                    <p className="hint">
                      Eyefinity was not ready: {retry.text} ChartFill tries again by itself at {new Date(retry.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.
                    </p>
                  )}
                  {run.watching?.id === r.id && <p className="hint">Waiting for the new patient to be saved in Eyefinity; then ChartFill fills the appointment.</p>}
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
      <ExamsToWrite />
    </section>
  );
}

export default PendingView;
