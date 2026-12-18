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

/** Reads `MM/dd/yyyy HH:mm` (optionally with `:ss`), the way Eyefinity's server writes a time, as a local date; null if it is anything else. */
export function parseEhrDate(s: string): Date | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m) return null;
  const [month, day, year, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number) as [number, number, number, number, number, number];
  const d = new Date(year, month - 1, day, hour, minute, second);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day ? d : null;
}

/**
 * Reads the calendar's own server reply (a list of events whose times are text). A time that cannot be read throws:
 * dropping that visit would make the sync remove it.
 */
export function toRawEvents(json: unknown): RawEvent[] {
  if (!Array.isArray(json)) throw new Error('Eyefinity did not send the calendar. Reload the Eyefinity page (F5), then try again.');
  const toDate = (v: unknown): Date => {
    const d = v instanceof Date ? v : typeof v === 'string' ? parseEhrDate(v) : null;
    if (!d) throw new Error(`Eyefinity sent a time ChartFill cannot read (${String(v)}). Nothing was read.`);
    return d;
  };
  return json.map((e: RawEvent) => {
    if (e.id === undefined || e.id === null || e.id === '') throw new Error('Eyefinity sent a visit without an id. Nothing was read.');
    return { ...e, start_date: toDate(e.start_date), end_date: toDate(e.end_date) };
  });
}

/** The address of one week of the calendar's data: the page's own load url with the range, time zone and a cache-buster set. */
export function dataUrl(loadUrl: string, pageUrl: string, from: Date, toExclusive: Date, timeshift: number, uid: number): string {
  const url = new URL(loadUrl, pageUrl);
  url.searchParams.set('timeshift', String(timeshift));
  url.searchParams.set('uid', String(uid));
  url.searchParams.set('from', toDateKey(from));
  url.searchParams.set('to', toDateKey(toExclusive));
  return url.toString();
}

export interface CollectResult {
  appointments: Appointment[];
  /** Weeks that could not be read; their appointments may be missing. */
  incompleteWeeks: string[];
  /** Why the last of those failed. */
  error?: string;
}

/**
 * Reads [from, to] from Eyefinity's server in chunks of at most seven days, so only what the server has saved counts.
 * Eyefinity sends every provider's visits of the office and hides the others in the browser, so only the visits of
 * `resourceId` (the provider shown in the Resource box) are kept. A visit without a provider throws: whose it is is never guessed.
 */
export async function collectAppointments(
  fetchEvents: (from: Date, toExclusive: Date) => Promise<RawEvent[]>,
  from: Date,
  to: Date,
  resourceId: string,
): Promise<CollectResult> {
  const byId = new Map<string, RawEvent>();
  const incompleteWeeks: string[] = [];
  let error: string | undefined;
  const endKey = toDateKey(to);
  const dayAfter = new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1);

  let start = new Date(from);
  while (start < dayAfter) {
    const week = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
    const end = week < dayAfter ? week : dayAfter;
    let events: RawEvent[] = [];
    try {
      events = await fetchEvents(start, end);
    } catch (e) {
      incompleteWeeks.push(toDateKey(start));
      error = e instanceof Error ? e.message : String(e);
    }
    for (const e of events) {
      if (e.resourceId === undefined || e.resourceId === null) throw new Error('Eyefinity sent a visit without a provider. Nothing was read.');
      if (String(e.resourceId) === resourceId) byId.set(String(e.id), e);
    }
    start = end;
  }

  const fromKey = toDateKey(from);
  const appointments = [...byId.values()]
    .filter(isAppointment)
    .map(toAppointment)
    .filter((a) => a.date >= fromKey && a.date <= endKey)
    .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime) || a.appointmentId.localeCompare(b.appointmentId));
  return { appointments, incompleteWeeks, ...(error ? { error } : {}) };
}

export type FindVisitResult =
  | { ok: true; found: { date: string; startTime: string; resourceId: string | null } | null }
  | { ok: false; error: string };

/**
 * Looks for one visit by its Eyefinity id over [from, to], in chunks of at most seven days, among EVERY provider's visits
 * (the server sends them all). A visit the calendar marks cancelled does not count. If a chunk cannot be read, the answer
 * is an error: "not found" is only ever said after the whole range was read.
 */
export async function findVisitById(
  fetchEvents: (from: Date, toExclusive: Date) => Promise<RawEvent[]>,
  appointmentId: string,
  from: Date,
  to: Date,
): Promise<FindVisitResult> {
  const dayAfter = new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1);
  const weeks: [Date, Date][] = [];
  for (let start = new Date(from); start < dayAfter; ) {
    const week = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
    const end = week < dayAfter ? week : dayAfter;
    weeks.push([start, end]);
    start = end;
  }
  // All weeks at once: one after another, 90 days would outlast the bridge's 30 s. Any week that fails is an error.
  let all: RawEvent[][];
  try {
    all = await Promise.all(weeks.map(([start, end]) => fetchEvents(start, end)));
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  for (const e of all.flat()) {
    if (String(e.id) !== appointmentId || !isAppointment(e)) continue;
    const a = toAppointment(e);
    if (a.status.some((s) => /cancel/i.test(s))) continue;
    return { ok: true, found: { date: a.date, startTime: a.startTime, resourceId: a.resourceId } };
  }
  return { ok: true, found: null };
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
  /** Eyefinity's service types, in its order; absent when the page showed none. */
  services?: { id: string; name: string }[];
}

export function buildExport(
  from: string,
  to: string,
  appointments: Appointment[],
  now = new Date(),
  exportId: string = crypto.randomUUID(),
  provider?: string,
  services?: { id: string; name: string }[],
): AppointmentExport {
  return {
    kind: 'appointments', exportId, exportedAt: now.toISOString(), from, to, count: appointments.length, appointments,
    ...(provider ? { provider } : {}),
    ...(services && services.length > 0 ? { services } : {}),
  };
}

/** The office's service types from the calendar toolbar's filter: the options whose value is a number above 0 (not All / Any). */
export function readServiceTypes(select: HTMLSelectElement | null): { id: string; name: string }[] {
  if (!select) return [];
  const out: { id: string; name: string }[] = [];
  for (const o of Array.from(select.options)) {
    const name = (o.textContent ?? '').trim();
    if (Number(o.value) > 0 && name) out.push({ id: o.value, name });
  }
  return out;
}
