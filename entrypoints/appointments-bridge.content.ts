import {
  attachPatientDetails,
  collectAppointments,
  findVisitById,
  dataUrl,
  parseDateKey,
  toPatientDetails,
  toRawEvents,
  waitForSettle,
  type PatientDetails,
  type SchedulerLike,
  shownProvider,
  withProvider,
} from '../src/appointments/appointments';
import { readDayData } from '../src/calendar/readDay';
import { cancelVisit, type VisitToCancel } from '../src/calendar/cancelVisit';
import { dayShading, highlightStart, providerProblem, readOpenedTime, serverClash, slotStart, type DayArea } from '../src/calendar/openSlot';
import { toEhrTime } from '../src/appointments/pendingRequests';
import { createPageLock } from '../src/appointments/pageLock';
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
// which the isolated content script cannot see. This reads the visits from the server endpoint the calendar itself loads
// from (GET only), so only what Eyefinity has saved counts. It never writes to the page's data.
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

    // This page-world script is throttled with its hidden tab and has no extension API, so waits are relayed to the content
    // script (content.ts), which gets them from the background. Without an answer it falls back to a plain timer.
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const id = crypto.randomUUID();
        const finish = () => {
          document.removeEventListener('chartfill:wake-response', onWake);
          clearTimeout(fallback);
          resolve();
        };
        const onWake = (event: Event) => {
          try {
            if ((JSON.parse(String((event as CustomEvent<unknown>).detail)) as { id: string }).id === id) finish();
          } catch {
            // Not ours.
          }
        };
        const fallback = setTimeout(finish, ms + 2000);
        document.addEventListener('chartfill:wake-response', onWake);
        document.dispatchEvent(new CustomEvent('chartfill:wake-request', { detail: JSON.stringify({ id, ms }) }));
      });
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
     * Opens the Add Appointment dialog for the card's time with scheduler.addEventNow, the call Eyefinity's own code uses.
     * It checks first that the calendar shows the card's provider and week and that the time is free, and afterwards that
     * the dialog shows the card's time (a wrong one is closed unsaved). Nothing is saved; the dialog only opens.
     */
    // The toolbar's provider box (the visible one; a narrow window uses the Overflow copy). The filter boxes are not it.
    const resourceBox = () => [...document.querySelectorAll<HTMLSelectElement>('#toolbarResourcesSelect, #toolbarResourcesSelectOverflow')].find((s) => s.offsetParent !== null) ?? document.querySelector<HTMLSelectElement>('#toolbarResourcesSelect');
    const readResource = () => [...(resourceBox()?.selectedOptions ?? [])].map((o) => o.text);
    /** The value of the one provider shown in the Resource box; undefined with none or several. */
    const shownResourceId = () => {
      const o = [...(resourceBox()?.selectedOptions ?? [])];
      return o.length === 1 ? o[0]!.value : undefined;
    };
    /** The one provider shown in the Resource box, or an error: a read for "no provider" must never be made. */
    const oneProviderId = () => {
      const id = shownResourceId();
      if (id === undefined) throw new Error("Choose exactly one provider in Eyefinity's Resource box, then try again.");
      return id;
    };
    /** One range of visits from the server endpoint the calendar loads from; it holds every provider's visits of the office (the page hides the others). */
    async function fetchEvents(from: Date, toExclusive: Date) {
      const loadUrl = (window as unknown as { scheduler?: { _load_url?: string } }).scheduler?._load_url;
      if (!loadUrl) throw new Error('The appointment calendar is not loaded. Open Appointments > Calendar and reload the page.');
      const res = await fetch(dataUrl(loadUrl, location.href, from, toExclusive, new Date().getTimezoneOffset(), Date.now()), {
        credentials: 'include',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) {
        throw new Error('Eyefinity did not send the calendar (signed out?). Reload the Eyefinity page (F5), then try again.');
      }
      return toRawEvents(await res.json());
    }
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
          if (!(await until(() => inFlight === 0, 8000))) throw new Error('Eyefinity is still switching provider. Try again in a moment.');
        }
      }
      const wrongProvider = providerProblem(readResource(), provider);
      if (wrongProvider) throw new Error(wrongProvider);
    }

    /**
     * The shaded areas (open, not taking appointments, exception, closed) of one day, read from the week the calendar shows
     * now; null when that day is not shown. They are drawn in the day's column at hour_size_px per hour from midnight.
     */
    function readAreas(date: string): DayArea[] | null {
      const day = parseDateKey(date);
      const scheduler = (window as unknown as { scheduler?: { config?: { hour_size_px?: number; first_hour?: number }; getState?(): { min_date: Date; max_date: Date } } }).scheduler;
      const st = scheduler?.getState?.();
      const hourPx = scheduler?.config?.hour_size_px;
      if (!day || !st || !hourPx || day < st.min_date || day >= st.max_date) return null;
      const column = [...document.querySelectorAll<HTMLElement>('.dhx_cal_data .dhx_scale_holder, .dhx_cal_data .dhx_scale_holder_now')].find(
        (h) => h.dataset.columnIndex === String(day.getDay()),
      );
      if (!column) return null;
      const first = (scheduler.config?.first_hour ?? 0) * 60;
      return [...column.querySelectorAll<HTMLElement>('.dhx_marked_timespan')].map((el) => {
        const top = parseFloat(el.style.top) || 0;
        const height = parseFloat(el.style.height) || 0;
        return { css: el.className, start: first + Math.round((top / hourPx) * 60), end: first + Math.round(((top + height) / hourPx) * 60) };
      });
    }

    /**
     * One provider's appointments on one day, without the patient lookups (quick). The visits are plain data and never need
     * the screen (see readDayData): a dialog may be open, and another provider than the one shown can be read. Only the
     * shading is read from the page, and the week the operator was viewing is put back after.
     */
    async function readDay(date: string, provider: string, pick: boolean) {
      const scheduler = (window as unknown as { scheduler?: SchedulerLike }).scheduler;
      if (!scheduler?.getEvents) throw new Error('The appointment calendar is not loaded. Open Appointments > Calendar and reload the page.');
      return readDayData(
        {
          dialogOpen: modalOpen,
          shownNames: readResource,
          options: () => [...(resourceBox()?.options ?? [])].map((o) => ({ value: o.value, text: o.text })),
          shownId: shownResourceId,
          pickProvider: (p) => ensureProvider(p, true),
          fetchEvents,
          weekOnScreen: (day) => {
            const state = scheduler.getState();
            return day >= state.min_date && day < state.max_date;
          },
          readAreas,
          readAreasAfterWeekSwitch: async (day, d) => {
            const state = scheduler.getState();
            try {
              scheduler.setCurrentView(day, 'week');
              await waitForSettle({ busy: () => inFlight > 0, count: () => scheduler.getEvents().length, sleep, now: () => Date.now() });
              return readAreas(d);
            } finally {
              scheduler.setCurrentView(state.date, state.mode);
            }
          },
        },
        date,
        provider,
        pick,
      );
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

    /** A failure with nothing opened or saved, so the runner may try the booking again by itself. */
    class RetryLater extends Error {}

    async function openSlot(slot: { provider: string; date: string; startTime: string; endTime?: string }): Promise<void> {
      type Sched = {
        setCurrentView?(d: Date, mode?: string): void;
        getState?(): { min_date: Date; max_date: Date };
        addEventNow?(e: { start_date: Date; end_date: Date }): unknown;
        getEvents?(from: Date, to: Date): { text?: string }[];
      };
      const scheduler = (window as unknown as { scheduler?: Sched }).scheduler;
      if (!scheduler?.setCurrentView || !scheduler.getState || !scheduler.addEventNow) throw new RetryLater('The appointment calendar is not loaded. Open Appointments > Calendar and reload the page.');
      if (modalOpen()) throw new RetryLater('A dialog is already open. Close it first.');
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
        throw new RetryLater('The calendar did not show that week. Open the week yourself, then try again.');
      }
      await sleep(300);

      const want = slotStart(slot.startTime);
      const [h, m] = want.split(':').map(Number) as [number, number];
      const start = new Date(y, mo - 1, d, h, m);
      const [eh, em] = (slot.endTime ?? '').split(':').map(Number);
      const end = eh !== undefined && em !== undefined && !Number.isNaN(eh) && !Number.isNaN(em) && eh * 60 + em > h * 60 + m
        ? new Date(y, mo - 1, d, eh, em)
        : new Date(start.getTime() + 5 * 60_000);
      // Never in closed (grey) or unshaded time. Blue exception time is allowed: the web app makes the desk confirm it first.
      const areas = readAreas(slot.date);
      const shading = areas && areas.length ? dayShading(areas) : null;
      const startMin = h * 60 + m;
      const endMin = end.getHours() * 60 + end.getMinutes() || 24 * 60;
      const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
      if (shading) {
        let covered = startMin;
        for (const a of shading) if (a.kind !== 'closed' && toMin(a.startTime) <= covered && toMin(a.endTime) > covered) covered = toMin(a.endTime);
        if (covered < endMin) throw new Error(`${slot.provider}'s calendar is closed at ${toEhrTime(want)} on that day (grey on the calendar). Nothing was opened.`);
      }
      // Only the card's provider is on the calendar (checked above), so anything already in that time is theirs.
      const taken = (scheduler.getEvents?.(start, end) ?? []).filter((e) => e.text !== 'New event');
      if (taken.length) throw new Error(`${toEhrTime(want)} is not free on the calendar (something is already there). Nothing was opened.`);
      // The page's copy can be stale, so ask the server too (the provider was verified above).
      const providerId = shownResourceId();
      let saved: Awaited<ReturnType<typeof fetchEvents>>;
      try {
        saved = await fetchEvents(day, new Date(y, mo - 1, d + 1));
      } catch (error) {
        throw new RetryLater(`Could not check ${toEhrTime(want)} in Eyefinity: ${error instanceof Error ? error.message : String(error)}. Nothing was opened.`);
      }
      if (serverClash(saved.filter((e) => String(e.resourceId) === providerId), start, end)) {
        throw new Error(`${toEhrTime(want)} is not free on the calendar (something is already there). Nothing was opened.`);
      }
      if ((window as unknown as { isLightboxOpen?: boolean }).isLightboxOpen === true) throw new RetryLater('A dialog is already open. Close it first.');
      // Eyefinity's own way to open Add Appointment for a time (its getAppointmentDetailHandler does the same): no mouse,
      // so a calendar that scrolls or redraws cannot move the slot.
      const timeInput = () => document.querySelector<HTMLInputElement>('#addApptModal #appointmentTime');
      const shown = await readOpenedTime(timeInput, async () => {
        scheduler.addEventNow!({ start_date: start, end_date: end });
        return until(modalOpen, 5000);
      }, until);
      if (shown === null) throw new RetryLater('Eyefinity did not open the dialog (the slot may be closed or in the past). Open the slot yourself.');

      // The dialog must be for the card's time. A wrong one is closed unsaved (its × only dismisses it).
      if (highlightStart(shown) !== want) {
        const close = [...document.querySelectorAll<HTMLElement>('#addApptModal .close, #addApptModal [data-dismiss="modal"]')].find((b) => b.getClientRects().length > 0);
        close?.click();
        await until(() => !modalOpen(), 3000);
        const closed = !modalOpen();
        const Failure = closed ? RetryLater : Error;
        throw new Failure(
          shown
            ? closed
              ? `Eyefinity opened ${shown} instead of ${toEhrTime(want)}, so ChartFill closed it unsaved. Try again.`
              : `Eyefinity opened ${shown} instead of ${toEhrTime(want)}. Close that dialog without saving, then try again.`
            : closed
              ? `Eyefinity did not show the slot's time, so ChartFill closed it unsaved. Nothing was saved.`
              : `Eyefinity did not show the slot's time. Close that dialog without saving, then try again.`,
        );
      }
      await sleep(400);
    }

    /**
     * Opens an existing appointment's dialog by its calendar id with scheduler.showLightbox, which is what a double-click
     * on the visit does (Eyefinity replaces showLightbox with its own dialog). The visit must be loaded on the calendar,
     * so the panel reads its day first. Nothing is saved; the dialog only opens.
     */
    async function openVisit(appointmentId: string): Promise<void> {
      const scheduler = (window as unknown as { scheduler?: { getEvents?(): { id: number | string }[]; showLightbox?(id: number | string): void } }).scheduler;
      if (!scheduler?.getEvents || !scheduler.showLightbox) throw new Error('The appointment calendar is not loaded. Open Appointments > Calendar and reload the page.');
      if (modalOpen() || (window as unknown as { isLightboxOpen?: boolean }).isLightboxOpen === true) throw new Error('A dialog is already open. Close it first.');
      const event = scheduler.getEvents().find((e) => String(e.id) === appointmentId);
      if (!event) throw new Error('That visit is not on the calendar shown. Open its day, then try again.');
      scheduler.showLightbox(event.id);
      if (!(await until(modalOpen, 5000))) throw new Error('Eyefinity did not open the visit. Double-click it on the calendar yourself.');
      await sleep(600); // the dialog loads the visit's details just after it shows
    }

    /** Cancels one visit with the page's own Cancel Appointment (cancelVisit.ts has the checks). */
    async function cancelOldVisit(v: VisitToCancel & { provider: string }): Promise<void> {
      type Page = {
        scheduler?: SchedulerLike;
        jQuery?: (sel: string) => { data(key: string): unknown };
        resetSelectedTimespan?(): void;
        showCancelAppointmentConfirmation?(id: number | string): void;
      };
      const page = window as unknown as Page;
      const { scheduler, jQuery } = page;
      if (!scheduler?.getEvents || !jQuery || !page.showCancelAppointmentConfirmation) throw new Error('Eyefinity\'s Cancel Appointment is not on this page.');
      const day = parseDateKey(v.date);
      if (!day) throw new Error('The visit has no valid date.');
      await cancelVisit(v, {
        events: () => scheduler.getEvents(),
        showDay: async () => {
          await ensureProvider(v.provider, true);
          const st = scheduler.getState();
          if (day < st.min_date || day >= st.max_date) scheduler.setCurrentView(day, 'week');
          await until(() => inFlight === 0, 8000);
        },
        askCancel: (id) => {
          page.resetSelectedTimespan?.();
          page.showCancelAppointmentConfirmation!(id);
        },
        askedId: () => jQuery('#confirmationModal').data('id'),
        until,
        sleep,
      });
    }

    // The runner's operations and the web app's reads share one page and one calendar view: one at a time.
    const pageLock = createPageLock();

    type EhrOp = {
      requestId: string;
      op: 'status' | 'search' | 'verify' | 'openSlot' | 'openVisit' | 'cancelVisit' | 'readDay' | 'findVisit' | 'checkPage';
      appointmentId?: string;
      slot?: { provider: string; date: string; startTime: string; endTime?: string };
      day?: { date: string; provider: string; switchProvider: boolean; whileDialogOpen?: boolean };
      find?: { appointmentId: string; from: string; to: string };
      cancel?: VisitToCancel & { provider: string };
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
          const slot = parsed.slot;
          await pageLock(() => openSlot(slot));
          replySearch({ requestId, ok: true });
        } else if (parsed.op === 'openVisit' && parsed.appointmentId) {
          const visitId = parsed.appointmentId;
          await pageLock(() => openVisit(visitId));
          replySearch({ requestId, ok: true });
        } else if (parsed.op === 'cancelVisit' && parsed.cancel) {
          const visit = parsed.cancel;
          await pageLock(() => cancelOldVisit(visit));
          replySearch({ requestId, ok: true });
        } else if (parsed.op === 'readDay' && parsed.day) {
          const d = parsed.day;
          replySearch({ requestId, ok: true, ...(await pageLock(() => readDay(d.date, d.provider, d.switchProvider))) });
        } else if (parsed.op === 'findVisit' && parsed.find) {
          const f = parsed.find;
          const from = parseDateKey(f.from);
          const to = parseDateKey(f.to);
          if (!from || !to || from > to) throw new Error('Choose a valid date range.');
          // Every provider's visits, so the Resource box is never touched; it still shares the page with the other reads.
          replySearch({ requestId, ...(await pageLock(() => findVisitById(fetchEvents, f.appointmentId, from, to))) });
        } else if (parsed.op === 'checkPage') {
          replySearch({ requestId, ok: true, problems: checkPage() });
        } else if (parsed.op === 'search' && parsed.query) {
          replySearch({ requestId, ok: true, ...(await searchEhrPatients(parsed.query, { findRows, fetchDetails: fetchPatientDetails })) });
        } else {
          throw new Error('Unknown request.');
        }
      } catch (error) {
        replySearch({ requestId, ok: false, error: error instanceof Error ? error.message : String(error), ...(error instanceof RetryLater ? { retry: true } : {}) });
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

        // Reads the shown provider's visits, so it must not overlap the provider being switched for a slot or visit.
        const result = await pageLock(async () => {
          const shown = readResource();
          const read = await collectAppointments(fetchEvents, from, to, oneProviderId());
          // A provider switched mid-read would tag one provider's visits as another's, and the sync would remove the first's.
          if (readResource().join('\n') !== shown.join('\n')) throw new Error('The provider in the Resource box changed during the read. Read again.');
          return { ...read, appointments: withProvider(read.appointments, shown), provider: shownProvider(shown) };
        });
        // Read-only: asks for each patient's record the same way the page's own patient panel does.
        const lookupFailures = await attachPatientDetails(result.appointments, fetchPatientDetails);
        reply({ requestId, ok: true, ...result, lookupFailures });
      } catch (error) {
        reply({ requestId, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    });
  },
});
