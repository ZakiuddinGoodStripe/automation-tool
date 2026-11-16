import {
  attachPatientDetails,
  collectAppointments,
  parseDateKey,
  toPatientDetails,
  type PatientDetails,
  type SchedulerLike,
  type WaitDeps,
} from '../src/appointments/appointments';

/** The page's own patient panel calls this with its anti-forgery token; so do we (GET only, nothing is changed). */
async function fetchPatientDetails(patientId: number): Promise<PatientDetails | null> {
  const office = (window as unknown as { officeContext?: { officeNumber?: string } }).officeContext?.officeNumber;
  const token = document.querySelector<HTMLInputElement>('#antiForgeryToken')?.value;
  if (!office || !token) return null;
  const res = await fetch(`/api/office/${encodeURIComponent(office)}/PatientDemographics/GetPatientSummaryById?id=${patientId}`, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', RequestVerificationToken: token },
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { data?: unknown; Data?: unknown };
  return toPatientDetails(body.data ?? body.Data ?? body);
}

// Runs in the page's own JavaScript world: the calendar is a DHTMLX Scheduler held in `window.scheduler`,
// which the isolated content script cannot see. This reads the events the page itself loads by stepping the
// calendar week by week, then puts it back on the week the operator was viewing. It never writes to the page's data.
export default defineContentScript({
  matches: ['https://pm.eyefinity.com/*'],
  world: 'MAIN',
  main() {
    // The scheduler gives no "week loaded" signal, so count the page's own requests in flight.
    let inFlight = 0;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
      inFlight += 1;
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          inFlight -= 1;
        }
      };
      this.addEventListener('loadend', finish);
      try {
        return origSend.apply(this, args);
      } catch (error) {
        finish();
        throw error;
      }
    };
    const origFetch = window.fetch;
    window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
      inFlight += 1;
      return origFetch.apply(window, args).finally(() => {
        inFlight -= 1;
      });
    };

    const reply = (payload: unknown) =>
      document.dispatchEvent(new CustomEvent('chartfill:appointments-response', { detail: JSON.stringify(payload) }));

    document.addEventListener('chartfill:appointments-request', async (event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      let requestId = '';
      try {
        const parsed = JSON.parse(String(detail)) as { requestId: string; from: string; to: string };
        requestId = parsed.requestId;
        const from = parseDateKey(parsed.from);
        const to = parseDateKey(parsed.to);
        if (!from || !to || from > to) throw new Error('Choose a valid date range.');

        const scheduler = (window as unknown as { scheduler?: SchedulerLike }).scheduler;
        if (!scheduler?.getEvents) throw new Error('The appointment calendar is not loaded on this page.');

        const deps: WaitDeps = {
          busy: () => inFlight > 0,
          count: () => scheduler.getEvents().length,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          now: () => Date.now(),
        };
        const result = await collectAppointments(scheduler, from, to, deps);
        // Read-only: asks for each patient's record the same way the page's own patient panel does.
        const lookupFailures = await attachPatientDetails(result.appointments, fetchPatientDetails);
        reply({ requestId, ok: true, ...result, lookupFailures });
      } catch (error) {
        reply({ requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    });
  },
});
