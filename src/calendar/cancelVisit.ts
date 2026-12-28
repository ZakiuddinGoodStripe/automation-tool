import { parseCard, toDateKey, toTime, type RawEvent } from '../appointments/appointments';

/** The old visit of a move, exactly as the server showed it a moment ago. */
export interface VisitToCancel {
  appointmentId: string;
  lastName: string;
  date: string; // yyyy-mm-dd
  startTime: string; // HH:mm
}

export interface CancelPage {
  events(): RawEvent[];
  /** Shows the visit's provider and week on the calendar, so the page has the visit loaded. */
  showDay(): Promise<void>;
  /** Eyefinity's own "Cancel Appointment" menu item: it opens the confirmation box and changes nothing. */
  askCancel(id: number | string): void;
  /** The visit the confirmation box is about (jQuery data the page's own code sets). */
  askedId(): unknown;
  until(test: () => boolean, ms: number): Promise<boolean>;
  sleep(ms: number): Promise<void>;
}

const shown = (el: Element | null) => !!el && el.classList.contains('show') && el.ownerDocument.defaultView!.getComputedStyle(el).display !== 'none';
const norm = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Cancels one visit the way the right-click menu does: opens Eyefinity's "Cancel Appointment" box and presses Yes once.
 * The same box also serves Delete, so Yes is pressed only when it says Cancel Appointment and is about this very visit.
 * Throws, with nothing cancelled, whenever anything is not as expected. That the visit is gone is for the caller to check.
 */
export async function cancelVisit(v: VisitToCancel, page: CancelPage, doc: Document = document): Promise<void> {
  const openBoxes = () => [...doc.querySelectorAll('.modal')].filter(shown);
  const openBox = () => openBoxes().length > 0;
  if (!(await page.until(() => !openBox(), 3000))) {
    const names = openBoxes().map((m) => (m.querySelector('.modal-title')?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || m.id || 'no title');
    throw new Error(`A dialog is open in Eyefinity (${names.join(', ')}).`);
  }
  await page.showDay();
  const find = () => page.events().find((e) => String(e.id) === v.appointmentId);
  if (!(await page.until(() => !!find(), 8000))) throw new Error('The visit is not on the calendar shown.');
  const event = find()!;
  if (toDateKey(event.start_date) !== v.date || toTime(event.start_date) !== v.startTime || norm(event.LastName) !== norm(v.lastName)) {
    throw new Error('The visit on the calendar is not the one expected.');
  }
  if (parseCard(event.text ?? '').status.some((s) => /checked\s*-?\s*(in|out)/i.test(s))) throw new Error('The patient is already checked in for it.');

  const box = () => doc.querySelector('#confirmationModal');
  // Bootstrap ignores hide() while a box fades in, and in a background tab the fade can outlast any wait here: the box would
  // stay open after Yes. Without its fade class the box opens and closes at once.
  const faded = box()?.classList.contains('fade');
  if (faded) box()!.classList.remove('fade');
  try {
    page.askCancel(event.id);
    if (!(await page.until(() => shown(box()), 5000))) throw new Error('Eyefinity did not ask to confirm the cancel.');
    await page.sleep(600);
    const isOurs = () => norm(box()?.querySelector('.modal-title')?.textContent) === 'cancel appointment' && String(page.askedId()) === v.appointmentId;
    const yes = box()!.querySelector<HTMLButtonElement>('#btnYes');
    if (!shown(box()) || !isOurs() || !yes || yes.disabled) {
      box()!.querySelector<HTMLButtonElement>('#btnConfirmationModalCancel')?.click(); // "No": nothing is cancelled
      throw new Error('Eyefinity asked something ChartFill does not know.');
    }
    yes.click();
    if (!(await page.until(() => !openBox(), 8000))) throw new Error('Eyefinity did not close its question. Look at what it says.');
  } finally {
    if (faded) box()?.classList.add('fade');
  }
}
