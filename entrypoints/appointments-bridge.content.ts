import {
  attachPatientDetails,
  collectAppointments,
  parseDateKey,
  toPatientDetails,
  type PatientDetails,
  type SchedulerLike,
  type WaitDeps,
} from '../src/appointments/appointments';
import { columnTitle, highlightStart, providerProblem, slotStart, weekdayOf } from '../src/calendar/openSlot';
import { buildSearchBody, searchEhrPatients, toRows, verifyEhrPatient, type PatientQuery, type PatientRow } from '../src/patientSearch/patientSearch';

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

// The body of the page's own latest patient search, so ours is asked the same way (office and any field we do not set).
let pageSearchBody: Record<string, unknown> | null = null;

/** The page's own patient search (POST, read-only), called the way the page calls it. */
async function findRows(q: PatientQuery): Promise<{ rows: PatientRow[]; total: number }> {
  const office = (window as unknown as { officeContext?: { officeNumber?: string } }).officeContext?.officeNumber;
  const token = document.querySelector<HTMLInputElement>('#antiForgeryToken')?.value;
  if (!office || !token) throw new Error('Open a patient or calendar page in Eyefinity first, then search again.');
  const res = await fetch(`/api/office/${encodeURIComponent(office)}/Patient/Search`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      RequestVerificationToken: token,
    },
    body: JSON.stringify(buildSearchBody(office, q, pageSearchBody)),
  });
  if (res.status === 401 || res.status === 403) throw new Error('Eyefinity has signed out. Sign in again and retry.');
  if (!res.ok) throw new Error(`Eyefinity refused the search (HTTP ${res.status}).`);
  return toRows(await res.json());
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
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest & { __cfUrl?: string }, method: string, url: string | URL, ...rest: unknown[]) {
      this.__cfUrl = String(url);
      return (origOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest & { __cfUrl?: string }, ...args: Parameters<XMLHttpRequest['send']>) {
      if (this.__cfUrl && /\/Patient\/Search$/i.test(this.__cfUrl.split('?')[0]!) && typeof args[0] === 'string') {
        try {
          pageSearchBody = JSON.parse(args[0]) as Record<string, unknown>;
        } catch {
          // Not JSON: keep what we had.
        }
      }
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

    const replySearch = (payload: unknown) =>
      document.dispatchEvent(new CustomEvent('chartfill:patient-search-response', { detail: JSON.stringify(payload) }));

    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const until = async (test: () => boolean, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (test()) return true;
        await sleep(100);
      }
      return test();
    };
    const modalOpen = () => {
      const m = document.querySelector<HTMLElement>('#addApptModal');
      return !!m && m.classList.contains('show') && getComputedStyle(m).display !== 'none';
    };

    /**
     * Opens the Add Appointment dialog from a calendar slot, as the operator's own click does: the same mouse events at
     * the slot's position. It checks first that the calendar shows the card's provider and the card's week, that the
     * spot is an empty slot (not an existing appointment), and that Eyefinity's own hover highlight reads the card's
     * start time. Any doubt throws before a click. Nothing is saved; the dialog only opens.
     */
    // The toolbar's provider box (the visible one; a narrow window uses the Overflow copy). The filter boxes are not it.
    const resourceBox = () => [...document.querySelectorAll<HTMLSelectElement>('#toolbarResourcesSelect, #toolbarResourcesSelectOverflow')].find((s) => s.offsetParent !== null) ?? document.querySelector<HTMLSelectElement>('#toolbarResourcesSelect');
    const readResource = () => [...(resourceBox()?.selectedOptions ?? [])].map((o) => o.text);
    const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

    /**
     * The calendar loads one provider at a time, so every read and every slot is for the provider in the Resource box.
     * With `pick`, choose the card's provider there as the operator would (exactly one matching option, else leave it);
     * either way, throw unless the box then shows exactly that provider.
     */
    async function ensureProvider(provider: string, pick: boolean): Promise<void> {
      if (pick && providerProblem(readResource(), provider)) {
        const select = resourceBox();
        const options = select ? [...select.options].filter((o) => same(o.text, provider)) : [];
        if (select && options.length === 1) {
          const jq = (window as unknown as { jQuery?: (el: Element) => { selectpicker?: (a: string, b?: unknown) => void; trigger(e: string): void } }).jQuery;
          for (const o of select.options) o.selected = false;
          options[0]!.selected = true;
          const wrapped = jq?.(select);
          wrapped?.selectpicker?.('refresh');
          select.dispatchEvent(new Event('change', { bubbles: true }));
          wrapped?.trigger('change');
          await until(() => !providerProblem(readResource(), provider), 3000);
          await sleep(500);
          await until(() => inFlight === 0, 8000);
        }
      }
      const wrongProvider = providerProblem(readResource(), provider);
      if (wrongProvider) throw new Error(wrongProvider);
    }

    /** One provider's appointments on one day, without the patient lookups (quick). The week shown is put back after. */
    async function readDay(date: string, provider: string, pick: boolean) {
      const scheduler = (window as unknown as { scheduler?: SchedulerLike }).scheduler;
      if (!scheduler?.getEvents) throw new Error('The appointment calendar is not loaded. Open Appointments > Calendar and reload the page.');
      if (modalOpen()) throw new Error('A dialog is open in Eyefinity. Close it first.');
      await ensureProvider(provider, pick);
      const day = parseDateKey(date);
      if (!day) throw new Error('Choose a valid date.');
      const result = await collectAppointments(scheduler, day, day, {
        busy: () => inFlight > 0,
        count: () => scheduler.getEvents().length,
        sleep,
        now: () => Date.now(),
      });
      if (result.incompleteWeeks.length) throw new Error('The calendar did not finish loading that week. Try again.');
      return result.appointments.filter((a) => a.date === date);
    }

    /** What ChartFill relies on in the calendar page, so a changed Eyefinity shows up front instead of in a half-done fill. */
    function checkPage(): string[] {
      const problems: string[] = [];
      const scheduler = (window as unknown as { scheduler?: { version?: string; getEvents?: unknown; setCurrentView?: unknown } }).scheduler;
      if (!scheduler?.getEvents || !scheduler.setCurrentView) return ['The appointment calendar is not loaded on this page. Open Appointments > Calendar.'];
      if (scheduler.version && !/^4\./.test(scheduler.version)) problems.push(`The calendar software changed (version ${scheduler.version}; ChartFill was built on 4.0).`);
      if (!resourceBox()) problems.push('The Resource (provider) box is not where ChartFill expects it.');
      if (!document.querySelector('#addApptModal')) problems.push('The Add Appointment dialog is not on the page.');
      if (!document.querySelector('#antiForgeryToken')) problems.push('Eyefinity looks signed out. Sign in again.');
      if (document.querySelectorAll('.dhx_scale_hour').length !== 24) problems.push('The calendar is not in the week view ChartFill expects (24 hour rows).');
      return problems;
    }

    async function openSlot(slot: { provider: string; date: string; startTime: string }): Promise<void> {
      type Sched = { setCurrentView?(d: Date, mode?: string): void; getState?(): { min_date: Date; max_date: Date } };
      const scheduler = (window as unknown as { scheduler?: Sched }).scheduler;
      if (!scheduler?.setCurrentView || !scheduler.getState) throw new Error('The appointment calendar is not loaded. Open Appointments > Calendar and reload the page.');
      if (modalOpen()) throw new Error('A dialog is already open. Close it first.');
      await ensureProvider(slot.provider, true);

      const [y, mo, d] = slot.date.split('-').map(Number) as [number, number, number];
      const day = new Date(y, mo - 1, d);
      const holders = () => [...document.querySelectorAll<HTMLElement>('.dhx_cal_data .dhx_scale_holder, .dhx_cal_data .dhx_scale_holder_now')].filter((h) => h.dataset.columnIndex !== undefined);
      const inWeek = () => {
        const st = scheduler.getState!();
        return day >= st.min_date && day < st.max_date;
      };
      if (!inWeek()) scheduler.setCurrentView!(day, 'week');
      if (!(await until(() => inWeek() && inFlight === 0 && holders().length === 7, 8000))) {
        throw new Error('The calendar did not show that week. Open the week yourself, then try again.');
      }
      await sleep(300);

      const column = weekdayOf(slot.date);
      const holder = holders().find((h) => h.dataset.columnIndex === String(column));
      const bar = document.querySelectorAll<HTMLElement>('.dhx_scale_bar')[column];
      if (!holder || !bar || bar.innerText.trim() !== columnTitle(slot.date)) throw new Error('Could not find that day on the calendar. Open the slot yourself.');
      const hours = [...document.querySelectorAll<HTMLElement>('.dhx_scale_hour')];
      if (hours.length !== 24) throw new Error('The calendar layout is not what this expects. Open the slot yourself.');

      const [h, m] = slotStart(slot.startTime).split(':').map(Number) as [number, number];
      hours[h]!.scrollIntoView({ block: 'center' });
      await sleep(200);
      const hourPx = hours[1]!.getBoundingClientRect().top - hours[0]!.getBoundingClientRect().top;
      const rect = holder.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y2 = hours[h]!.getBoundingClientRect().top + (m / 60) * hourPx + (hourPx / 12) * 0.4; // inside the 5-minute row
      const target = document.elementFromPoint(x, y2);
      if (!target || !holder.contains(target) || target.closest('.dhx_cal_event, .dhx_cal_event_line, .dhx_cal_event_clear')) {
        throw new Error('That slot is not free on the calendar (something is already there), or is off screen. Nothing was opened.');
      }

      const fire = (type: string, detail = 1) =>
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y2, detail, button: 0 }));
      fire('mousemove');
      await sleep(250);
      const shown = document.querySelector<HTMLElement>('.highlighted_time')?.innerText ?? '';
      if (highlightStart(shown) !== slotStart(slot.startTime)) {
        throw new Error(`Could not confirm the slot: the calendar highlighted "${shown.trim() || 'nothing'}" instead of ${slotStart(slot.startTime)}. Nothing was opened. Open the slot yourself.`);
      }

      // One click first: if Eyefinity opens its dialog on a single click, a second would act on the open dialog.
      const press = (n: number) => {
        fire('mousedown', n);
        fire('mouseup', n);
        fire('click', n);
      };
      press(1);
      if (!(await until(modalOpen, 1200))) {
        press(2);
        fire('dblclick', 2);
        if (!(await until(modalOpen, 5000))) throw new Error('Eyefinity did not open the dialog (the slot may be closed or in the past). Open the slot yourself.');
      }
      await sleep(400);
    }

    type EhrOp = {
      requestId: string;
      op: 'status' | 'search' | 'verify' | 'openSlot' | 'readDay' | 'checkPage';
      slot?: { provider: string; date: string; startTime: string };
      day?: { date: string; provider: string; switchProvider: boolean };
      query?: PatientQuery;
      patient?: { id: string; firstName: string; lastName: string; dateOfBirth: string };
    };
    document.addEventListener('chartfill:patient-search-request', async (event) => {
      let requestId = '';
      try {
        const parsed = JSON.parse(String((event as CustomEvent<unknown>).detail)) as EhrOp;
        requestId = parsed.requestId;
        if (parsed.op === 'status') {
          const office = (window as unknown as { officeContext?: { officeNumber?: string } }).officeContext?.officeNumber;
          const token = document.querySelector<HTMLInputElement>('#antiForgeryToken')?.value;
          if (!office || !token) throw new Error('Open a calendar or patient page in Eyefinity and sign in.');
          replySearch({ requestId, ok: true });
        } else if (parsed.op === 'verify' && parsed.patient) {
          replySearch({ requestId, ok: true, ...(await verifyEhrPatient(parsed.patient, { findRows })) });
        } else if (parsed.op === 'openSlot' && parsed.slot) {
          await openSlot(parsed.slot);
          replySearch({ requestId, ok: true });
        } else if (parsed.op === 'readDay' && parsed.day) {
          replySearch({ requestId, ok: true, appointments: await readDay(parsed.day.date, parsed.day.provider, parsed.day.switchProvider) });
        } else if (parsed.op === 'checkPage') {
          replySearch({ requestId, ok: true, problems: checkPage() });
        } else if (parsed.op === 'search' && parsed.query) {
          replySearch({ requestId, ok: true, ...(await searchEhrPatients(parsed.query, { findRows, fetchDetails: fetchPatientDetails })) });
        } else {
          throw new Error('Unknown request.');
        }
      } catch (error) {
        replySearch({ requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    });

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
