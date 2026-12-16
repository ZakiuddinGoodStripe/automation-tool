/**
 * Opening a calendar slot (the Eyefinity calendar is a DHTMLX scheduler). The page-world bridge opens it; what can be
 * decided without a page lives here so it can be tested.
 */

/** The start of the slot the calendar's hover highlight shows ("01:05 AM - 01:25 AM"), as 24-hour HH:mm; blank if unreadable. */
export function highlightStart(text: string): string {
  const m = /^\s*(\d{1,2}):(\d{2})\s*([AP])M\b/i.exec(text);
  if (!m) return '';
  const hour = (Number(m[1]) % 12) + (m[3]!.toUpperCase() === 'P' ? 12 : 0);
  return `${String(hour).padStart(2, '0')}:${m[2]}`;
}

/** The calendar's slots are 5 minutes, so a start such as 06:46 opens the slot that holds it (06:45). */
export function slotStart(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return `${String(h).padStart(2, '0')}:${String(m - (m % 5)).padStart(2, '0')}`;
}

/** Whether any visit the server sent overlaps [start, end). A visit ending exactly at start, or starting exactly at end, is not a clash. */
export function serverClash(events: { start_date: Date; end_date: Date }[], start: Date, end: Date): boolean {
  return events.some((e) => e.start_date < end && e.end_date > start);
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Checks that the calendar's Resource box shows exactly the card's provider. Several selected, none, or another
 * provider is an error that says what the box shows; nothing is ever clicked to change it.
 */
export function providerProblem(selected: string[], wanted: string): string {
  const names = [...new Set(selected.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (names.length === 0) return 'Could not read the Resource box on the calendar. Choose the provider there, then open the slot yourself.';
  if (names.length === 1 && norm(names[0]!) === norm(wanted)) return '';
  return `The calendar is showing ${names.join(' and ')}. Choose only ${wanted} in the Resource box, then try again.`;
}

/**
 * An Add Appointment dialog that is already open must be for the card's provider, day and start time, or filling it
 * would book the wrong slot. Returns '' when it matches, else a message. A blank date is not judged (the dialog only
 * shows it once the slot is set).
 */
export function dialogSlotProblem(
  open: { resource: string; date: string; time: string },
  card: { provider: string; date: string; startTime: string },
): string {
  const [y, m, d] = card.date.split('-').map(Number) as [number, number, number];
  const t = highlightStart(open.time.replace(/^\s*(\d{1,2}:\d{2})\s*([AP]M)/i, '$1 $2'));
  const same =
    norm(open.resource) === norm(card.provider) &&
    t === slotStart(card.startTime) &&
    (!open.date.trim() || open.date.trim() === `${m}/${d}/${y}`);
  if (same) return '';
  return `The open dialog is for ${open.resource || 'another provider'} ${open.date} ${open.time}, not this visit (${card.provider} ${m}/${d}/${y} ${card.startTime}). Close it, then try again.`;
}

/** A shaded area of one day on the Eyefinity calendar: its CSS class and where it lies, in minutes after midnight. */
export interface DayArea {
  css: string;
  start: number;
  end: number;
}

/** How Eyefinity shades a time: peach = open, blue = exception (not normally taken, may be booked on purpose), grey = closed. */
export type AreaKind = 'open' | 'exception' | 'closed';
export interface ShadedTime {
  kind: AreaKind;
  startTime: string; // HH:mm
  endTime: string;
}

/**
 * A day's shading from the calendar's areas (DHTMLX marked timespans): peach `available_section` is open; blue
 * `unavailable_section` and `unavailable_exception` ("Exception", "Training") are exception time and win over peach;
 * grey `officeClosed_section` ("Closed") wins over both. Unshaded time is left out. Worked out in 5-minute steps.
 */
export function dayShading(areas: DayArea[]): ShadedTime[] {
  const STEP = 5;
  const grid = new Array<AreaKind | null>((24 * 60) / STEP).fill(null);
  const has = (a: DayArea, cls: string) => a.css.split(/\s+/).includes(cls);
  const paint = (test: (a: DayArea) => boolean, kind: AreaKind) => {
    for (const a of areas) {
      if (!test(a)) continue;
      for (let i = Math.max(0, Math.round(a.start / STEP)); i < Math.min(grid.length, Math.round(a.end / STEP)); i++) grid[i] = kind;
    }
  };
  paint((a) => has(a, 'available_section'), 'open');
  paint((a) => has(a, 'unavailable_section') || has(a, 'unavailable_exception'), 'exception');
  paint((a) => has(a, 'officeClosed_section'), 'closed');
  const hhmm = (i: number) => `${String(Math.floor((i * STEP) / 60)).padStart(2, '0')}:${String((i * STEP) % 60).padStart(2, '0')}`;
  const out: ShadedTime[] = [];
  for (let i = 0; i < grid.length; ) {
    const kind = grid[i];
    let j = i;
    while (j < grid.length && grid[j] === kind) j++;
    if (kind) out.push({ kind, startTime: hhmm(i), endTime: hhmm(j) });
    i = j;
  }
  return out;
}

/**
 * Opens the dialog and reads the time it shows. The Add Appointment dialog is reused and only hidden, so its time box
 * still holds the last visit's time; it is emptied first so only the time Eyefinity writes now is read. `open` opens the
 * dialog and says whether it showed; null when it did not. The time is waited for only once the dialog shows.
 */
export async function readOpenedTime(
  box: () => { value: string } | null,
  open: () => Promise<boolean>,
  until: (test: () => boolean, ms: number) => Promise<boolean>,
): Promise<string | null> {
  const before = box();
  if (before) before.value = '';
  if (!(await open())) return null;
  await until(() => (box()?.value ?? '').trim() !== '', 3000);
  return (box()?.value ?? '').trim();
}
