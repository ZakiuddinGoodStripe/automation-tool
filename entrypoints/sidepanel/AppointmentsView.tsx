import { useState } from 'react';
import type { FetchAppointmentsResponse, SendAppointmentsResponse } from '@/src/messages';
import { buildExport, toDateKey, type AppointmentExport } from '@/src/appointments/appointments';
import type { Settings } from '@/src/settings/settings';
import { Chip } from './ui';

function addDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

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

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

type SendState = { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent'; text: string } | { kind: 'failed'; text: string };

function AppointmentsView({ settings }: { settings: Settings }) {
  const today = new Date();
  const [from, setFrom] = useState(toDateKey(today));
  const [to, setTo] = useState(toDateKey(addDays(today, 6)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The export is built once per fetch, so a retry of the same fetch carries the same exportId.
  const [result, setResult] = useState<{ payload: AppointmentExport; incompleteWeeks: string[]; lookupFailures: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [sendState, setSendState] = useState<SendState>({ kind: 'idle' });

  const validRange = Boolean(from) && Boolean(to) && from <= to;

  function preset(start: Date, end: Date) {
    setFrom(toDateKey(start));
    setTo(toDateKey(end));
  }

  async function fetchAppointments() {
    setBusy(true);
    setError(null);
    setResult(null);
    setCopied(false);
    setSendState({ kind: 'idle' });
    try {
      const tabId = await getActiveTabId();
      const readAt = new Date(); // before the read: the server is told how old the reading is
      const res = (await browser.tabs.sendMessage(tabId, { type: 'FETCH_APPOINTMENTS', from, to })) as FetchAppointmentsResponse;
      if (!res.ok) setError(res.error);
      else setResult({ payload: buildExport(from, to, res.appointments, readAt, undefined, res.provider), incompleteWeeks: res.incompleteWeeks, lookupFailures: res.lookupFailures ?? 0 });
    } catch (err) {
      setError(friendly(err));
    } finally {
      setBusy(false);
    }
  }

  const appointments = result?.payload.appointments ?? [];
  const json = result ? JSON.stringify(result.payload, null, 2) : '';
  const canSend = Boolean(settings.appointmentsUrl);
  // A partial export would look like cancellations to a receiver that treats the range as complete.
  const incomplete = (result?.incompleteWeeks.length ?? 0) > 0;

  function download() {
    if (!result) return;
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `appointments_${result.payload.from}_to_${result.payload.to}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function send() {
    if (!result) return;
    setSendState({ kind: 'sending' });
    try {
      const res = (await browser.runtime.sendMessage({ type: 'SEND_APPOINTMENTS', export: result.payload })) as SendAppointmentsResponse;
      if (!res.ok) return setSendState({ kind: 'failed', text: res.error });
      const detail = [
        res.received !== null && `${res.received} received`,
        res.created !== null && `${res.created} accepted`,
        res.removed != null && res.removed > 0 && `${res.removed} removed`,
        res.failed > 0 && `${res.failed} refused`,
        res.checkInIds.length > 0 && `check-in id ${res.checkInIds.slice(0, 5).join(', ')}`,
      ].filter(Boolean);
      setSendState({
        kind: 'sent',
        text: `Sent ${result.payload.count} appointments to ${hostOf(settings.appointmentsUrl)}${detail.length ? ` (${detail.join(', ')})` : ''}.`,
      });
    } catch (err) {
      setSendState({ kind: 'failed', text: friendly(err) });
    }
  }

  async function copy() {
    await navigator.clipboard.writeText(json);
    setCopied(true);
  }

  const thisWeekStart = addDays(today, -today.getDay());

  return (
    <>
      <p className="note">
        Reads the appointments on the calendar you have open in Eyefinity (the resource shown in the Resource box) for the
        dates you choose, and exports them as JSON.
      </p>

      <div className="actions">
        <label className="field">
          From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="field">
          To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>

      <div className="actions">
        <button className="link" onClick={() => preset(today, today)}>
          Today
        </button>
        <button className="link" onClick={() => preset(thisWeekStart, addDays(thisWeekStart, 6))}>
          This week
        </button>
        <button className="link" onClick={() => preset(today, addDays(today, 6))}>
          Next 7 days
        </button>
        <button className="link" onClick={() => preset(new Date(today.getFullYear(), today.getMonth(), 1), new Date(today.getFullYear(), today.getMonth() + 1, 0))}>
          This month
        </button>
      </div>

      {!validRange && <p className="warn-text">Choose a start date that is on or before the end date.</p>}

      <button className="primary" onClick={fetchAppointments} disabled={busy || !validRange}>
        {busy ? 'Reading the calendar…' : 'Fetch appointments'}
      </button>
      {busy && (
        <p className="note" aria-live="polite">
          Stepping through each week of the range. The calendar will move while this runs and returns to your week when done.
        </p>
      )}

      {error && <div className="msg bad" role="alert">{error}</div>}

      {result && (
        <>
          <div className="summary">
            <Chip kind="good" icon="check-circle">{appointments.length} appointments</Chip>
            <Chip kind="grey" icon="calendar">
              {result.payload.from} to {result.payload.to}
            </Chip>
          </div>

          {result.incompleteWeeks.length > 0 && (
            <p className="warn-text">
              Some weeks did not finish loading, so appointments may be missing: week of {result.incompleteWeeks.join(', ')}.
              Fetch again to retry.
            </p>
          )}

          {result.lookupFailures > 0 && (
            <p className="warn-text">
              Could not read the patient record for {result.lookupFailures} patient(s). Their appointments are still sent, without
              date of birth, sex, phone, email or address.
            </p>
          )}

          {appointments.length === 0 ? (
            <p className="note">No appointments in this range for the selected resource.</p>
          ) : (
            <ul className="results">
              {appointments.map((a) => (
                <li key={a.appointmentId}>
                  <div>
                    <div className="label">
                      {a.lastName}, {a.firstName}
                      {a.age !== null ? ` (${a.age})` : ''}
                    </div>
                    <div className="value">
                      {a.date} {a.startTime}-{a.endTime} · {a.appointmentType}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="actions">
            <button className="primary" onClick={download} disabled={appointments.length === 0}>
              Download JSON
            </button>
            <button className="secondary" onClick={copy} disabled={appointments.length === 0}>
              {copied ? 'Copied' : 'Copy JSON'}
            </button>
          </div>

          <section className="preview" aria-label="Send to the appointments service">
            {canSend ? (
              <>
                <p className="note">
                  Sends these {appointments.length} appointments, including patient names and ids, to{' '}
                  <strong>{hostOf(settings.appointmentsUrl)}</strong>. Nothing is sent until you click.
                </p>
                {incomplete && (
                  <p className="warn-text">Fetch again until every week loads before sending, so the service does not receive a partial range.</p>
                )}
                <button className="primary" onClick={send} disabled={sendState.kind === 'sending' || incomplete}>
                  {sendState.kind === 'sending'
                    ? 'Sending…'
                    : sendState.kind === 'sent'
                      ? 'Send again'
                      : `Send to ${hostOf(settings.appointmentsUrl)}`}
                </button>
              </>
            ) : (
              <p className="note">To send these to an external service, add the server address and sign in under Settings.</p>
            )}
            {sendState.kind === 'sent' && <div className="msg ok" role="status">{sendState.text}</div>}
            {sendState.kind === 'failed' && <div className="msg bad" role="alert">{sendState.text}</div>}
          </section>
          <p className="note">
            Download and Copy stay on this device. Sending goes only to the service address saved in Settings, and only when you click.
          </p>
        </>
      )}
    </>
  );
}

export default AppointmentsView;
