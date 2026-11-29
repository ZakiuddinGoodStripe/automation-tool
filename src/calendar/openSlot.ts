/**
 * Opening a calendar slot the way the operator does (the Eyefinity calendar is a DHTMLX scheduler). The page-world
 * bridge does the clicking; what can be decided without a page lives here so it can be tested.
 */

/** Day of the week for a yyyy-mm-dd date, Sunday = 0 (the calendar's first column). */
export function weekdayOf(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).getDay();
}

/** How the calendar titles a day column ("Sun, November 29"), to check the column is the day on the card. */
export function columnTitle(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'long', day: 'numeric' });
}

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
