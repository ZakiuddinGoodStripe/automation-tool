/**
 * Reads appointments out of the Eyefinity calendar (a DHTMLX Scheduler) for a date range.
 * Pure logic against a minimal scheduler interface, so it is testable without the page.
 * The page-world bridge (entrypoints/appointments-bridge.content.ts) supplies the real scheduler.
 */

/** What we use of a scheduler event. The real ones carry many more fields. */
export interface RawEvent {
  id: number | string;
  text?: string;
  start_date: Date;
  end_date: Date;
  resourceId?: number | string;
  PatientId?: number;
  FirstName?: string;
  LastName?: string;
  NickName?: string;
  Duration?: string;
  Confirmed?: boolean;
  IsTelehealthEnabled?: boolean;
  Note?: string;
}

export interface SchedulerLike {
  getEvents(): RawEvent[];
  /** Empties the page's events and its record of loaded weeks, so each week is fetched again when viewed. */
  clearAll(): void;
  getState(): { date: Date; mode: string; min_date: Date; max_date: Date };
  setCurrentView(date: Date, mode: string): void;
}

/** What the EHR's patient record adds to a calendar event. Every field is null when the EHR has none. */
export interface PatientDetails {
  /** MM/DD/YYYY. */
  dateOfBirth: string | null;
  /** The EHR's birth sex, usually "M" or "F". */
  gender: string | null;
  phone: string | null;
  email: string | null;
  /** Street line(s). */
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
}

const text = (v: unknown, max: number): string | null => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s.slice(0, max) : null;
};

/** Reads the EHR's patient summary (GetPatientSummaryById). Returns null when the reply is not a patient record. */
export function toPatientDetails(raw: unknown): PatientDetails | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const a = (r.Address && typeof r.Address === 'object' ? r.Address : {}) as Record<string, unknown>;
  // The EHR writes 8/8/1973; the check-in service wants MM/DD/YYYY.
  const dob = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(typeof r.DateOfBirth === 'string' ? r.DateOfBirth.trim() : '');
  const street = [text(a.Address1, 200), text(a.Address2, 200)].filter(Boolean).join(', ');
  return {
    dateOfBirth: dob ? `${pad(Number(dob[1]))}/${pad(Number(dob[2]))}/${dob[3]}` : null,
    gender: text(r.Sex, 20),
    phone: text(r.PrimaryPhone, 15),
    email: text(r.Email, 100),
    address: street ? street.slice(0, 200) : null,
    city: text(a.City, 100),
    state: text(a.State, 50),
    zip: text(a.ZipCode, 10),
  };
}

/**
 * Looks up each distinct patient once and attaches the result as `patient`. A patient whose lookup fails is left
 * without details: the appointment is still sent. Returns how many patients could not be looked up.
 */
export async function attachPatientDetails(
  appointments: Appointment[],
  fetchOne: (patientId: number) => Promise<PatientDetails | null>,
  concurrency = 4,
): Promise<number> {
  const ids = [...new Set(appointments.map((a) => a.patientId).filter((id): id is number => id !== null))];
  const found = new Map<number, PatientDetails>();
  let failed = 0;
  let next = 0;
  const worker = async () => {
    for (let id = ids[next++]; id !== undefined; id = ids[next++]) {
      try {
        const d = await fetchOne(id);
        if (d) found.set(id, d);
        else failed += 1;
      } catch {
        failed += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
  for (const a of appointments) {
    const d = a.patientId === null ? undefined : found.get(a.patientId);
    if (d) a.patient = d;
  }
  return failed;
}

export interface Appointment {
  appointmentId: string;
  patientId: number | null;
  firstName: string;
  lastName: string;
  age: number | null;
  /** Local date, YYYY-MM-DD. */
  date: string;
  /** Local time, HH:MM (24h). */
  startTime: string;
  endTime: string;
  durationMinutes: number;
  appointmentType: string;
  visionInsurance: string | null;
  medicalInsurance: string | null;
  /** Status lines shown on the card, e.g. "Confirmed", "Scheduled". */
  status: string[];
  /** The icons in the card's title row, by name: `scheduler-icon-note` -> "note" (also "confirmed", "minor"). */
  icons?: string[];
  note: string | null;
  telehealth: boolean;
  resourceId: string | null;
  /** The provider's name in the calendar's Resource box when it was read; absent unless exactly one was shown. */
  provider?: string;
  /** The EHR's Confirmation Status (the event's own flag); absent when the event does not carry it. */
  confirmed?: boolean;
  /** From the EHR patient record; absent when it could not be read. */
  patient?: PatientDetails;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The clinic (Naples, Florida) is on Eastern time: its "today" is not the PC's, whatever the PC is set to. */
export const CLINIC_TZ = 'America/New_York';

/** yyyy-mm-dd of an instant on the clinic's Eastern calendar. */
export function clinicDayKey(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CLINIC_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

const toTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Parses `YYYY-MM-DD` as a local date; null if malformed. */
export function parseDateKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return toDateKey(d) === key ? d : null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * The calendar card is stored as HTML: a title block (name, age, icons), then one line per detail
 * separated by <br/>. Only the part after the title block is read here; name and times come from
 * structured fields instead, which are more reliable.
 */
export function parseCard(html: string): Pick<Appointment, 'age' | 'appointmentType' | 'visionInsurance' | 'medicalInsurance' | 'status' | 'icons'> {
  const ageMatch = /schedule-appt-title-age[^>]*>\s*\(\s*(\d+)\s*\)/.exec(html);
  const iconRow = /schedule-appt-title-icons[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
  const icons = [...iconRow.matchAll(/scheduler-icon-([\w-]+)/g)].map((m) => m[1]!);
  // Drop the title row: it is a run of nested divs that ends before the first line break.
  const plain = (s: string) => decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  const lines = html
    .split(/<br\s*\/?>/i)
    // The first chunk is "<title block> <appointment type>"; the type is what follows the last closing div.
    .map((chunk, i) => plain(i === 0 ? chunk.replace(/^[\s\S]*<\/div>/i, '') : chunk))
    .filter(Boolean);

  const [appointmentType = '', ...rest] = lines;
  let visionInsurance: string | null = null;
  let medicalInsurance: string | null = null;
  const status: string[] = [];
  for (const line of rest) {
    const vision = /^Vision Insurance:\s*(.*)$/i.exec(line);
    const medical = /^Medical Insurance:\s*(.*)$/i.exec(line);
    if (vision) visionInsurance = vision[1] || null;
    else if (medical) medicalInsurance = medical[1] || null;
    else if (!/^\d{1,2}:\d{2}\s*[AP]M\s*-\s*\d{1,2}:\d{2}\s*[AP]M$/i.test(line)) status.push(line);
  }
  return {
    age: ageMatch ? Number(ageMatch[1]) : null,
    appointmentType,
    visionInsurance,
    medicalInsurance,
    status,
    icons,
  };
}

/**
 * The calendar loads one provider at a time (the one in its Resource box), so every appointment of a read is that
 * provider's. With anything but exactly one name shown, nothing is claimed.
 */
export function withProvider(appointments: Appointment[], shown: string[]): Appointment[] {
  const name = shownProvider(shown);
  return name ? appointments.map((a) => ({ ...a, provider: name })) : appointments;
}

/** The provider of a read: the one name shown in the Resource box; undefined with none or several. */
export function shownProvider(shown: string[]): string | undefined {
  return (shown.length === 1 ? shown[0]!.trim() : '') || undefined;
}

/** Whether this event is a real appointment, as opposed to a block like "Closed" or an exception. */
export function isAppointment(e: RawEvent): boolean {
  return Boolean(e.PatientId) && e.start_date instanceof Date && e.end_date instanceof Date;
}

export function toAppointment(e: RawEvent): Appointment {
  const card = parseCard(e.text ?? '');
  const minutes = Math.round((e.end_date.getTime() - e.start_date.getTime()) / 60000);
  return {
    appointmentId: String(e.id),
    patientId: e.PatientId ?? null,
    firstName: e.FirstName ?? '',
    lastName: e.LastName ?? '',
    ...card,
    date: toDateKey(e.start_date),
    startTime: toTime(e.start_date),
    endTime: toTime(e.end_date),
    durationMinutes: minutes,
    note: e.Note?.trim() ? e.Note.trim() : null,
    telehealth: Boolean(e.IsTelehealthEnabled),
    resourceId: e.resourceId === undefined ? null : String(e.resourceId),
    ...(typeof e.Confirmed === 'boolean' ? { confirmed: e.Confirmed } : {}),
  };
}

export interface WaitDeps {
  /** True while the page still has requests in flight. */
  busy(): boolean;
  count(): number;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface WaitOptions {
  /** Poll interval. */
  tickMs?: number;
  /** Nothing in flight and no new events for this long means the week has loaded. */
  quietMs?: number;
  /** Give up waiting after this long and use what is there. */
  timeoutMs?: number;
}

/** Waits for a week's events to arrive. The scheduler gives no "loaded" signal, so this watches the page's requests and the event count. */
export async function waitForSettle(deps: WaitDeps, { tickMs = 100, quietMs = 600, timeoutMs = 15000 }: WaitOptions = {}): Promise<boolean> {
  const start = deps.now();
  let last = deps.count();
  let quietSince = deps.now();
  while (deps.now() - start < timeoutMs) {
    await deps.sleep(tickMs);
    const n = deps.count();
    if (deps.busy() || n !== last) {
      last = n;
      quietSince = deps.now();
    } else if (deps.now() - quietSince >= quietMs) {
      return true;
    }
  }
  return false;
}

export interface CollectResult {
  appointments: Appointment[];
  /** Weeks that never finished loading in time; their appointments may be missing. */
  incompleteWeeks: string[];
}

/**
 * Visits each calendar week touching [from, to], collects the loaded events, and puts the calendar back on the week the operator was viewing.
 * The scheduler caches events it has loaded, so each id is read once and the range is applied afterwards.
 */
export async function collectAppointments(
  scheduler: SchedulerLike,
  from: Date,
  to: Date,
  deps: WaitDeps,
  options?: WaitOptions,
  /** Called while each week is shown and loaded, before the next one (to read what only the page shows). */
  onWeek?: () => void,
  /**
   * Fetch every week again. Eyefinity keeps a week once loaded and never fetches it again, so without this a visit
   * deleted since (a cancel in Eyefinity deletes it) is still read as booked. Never while an Eyefinity dialog is open.
   */
  fresh = false,
): Promise<CollectResult> {
  const original = scheduler.getState();
  if (fresh) scheduler.clearAll();
  const originalDate = new Date(original.date);
  const originalMode = original.mode;
  const byId = new Map<string, RawEvent>();
  const incompleteWeeks: string[] = [];
  const endKey = toDateKey(to);

  try {
    let cursor = new Date(from);
    for (let guard = 0; guard < 200 && toDateKey(cursor) <= endKey; guard++) {
      scheduler.setCurrentView(cursor, 'week');
      const { min_date, max_date } = scheduler.getState();
      const loaded = await waitForSettle(deps, options);
      if (!loaded) incompleteWeeks.push(toDateKey(min_date));
      for (const e of scheduler.getEvents()) byId.set(String(e.id), e);
      onWeek?.();
      // Step by the scheduler's own week boundaries so the first-day-of-week setting never matters.
      cursor = new Date(max_date);
    }
  } finally {
    scheduler.setCurrentView(originalDate, originalMode);
  }

  const fromKey = toDateKey(from);
  const appointments = [...byId.values()]
    .filter(isAppointment)
    .map(toAppointment)
    .filter((a) => a.date >= fromKey && a.date <= endKey)
    .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime) || a.appointmentId.localeCompare(b.appointmentId));
  return { appointments, incompleteWeeks };
}

export interface AppointmentExport {
  /** Identifies this export. Re-sending the same export reuses it, so the receiver can recognise a retry. */
  kind: 'appointments';
  exportId: string;
  exportedAt: string;
  from: string;
  to: string;
  count: number;
  appointments: Appointment[];
  /** The provider shown in the Resource box when the read was made; absent unless exactly one was shown. */
  provider?: string;
}

export function buildExport(
  from: string,
  to: string,
  appointments: Appointment[],
  now = new Date(),
  exportId: string = crypto.randomUUID(),
  provider?: string,
): AppointmentExport {
  return { kind: 'appointments', exportId, exportedAt: now.toISOString(), from, to, count: appointments.length, appointments, ...(provider ? { provider } : {}) };
}
