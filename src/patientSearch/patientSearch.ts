import type { PatientDetails } from '../appointments/appointments';

/** What the web app asks for: the same boxes as Eyefinity's own patient search. Any one of them is enough. */
export interface PatientQuery {
  firstName: string;
  lastName: string;
  /** YYYY-MM-DD, or blank */
  dateOfBirth: string;
  phone: string;
  zip: string;
  mrn: string;
  includeInactive: boolean;
  includeResponsibleParty: boolean;
}

/** One patient found in the EHR. Demographics only; the shape matches the web app's PatientRecord, plus the MRN. */
export interface PatientHit {
  /** The EHR's own patient id. */
  id: string;
  mrn: string;
  inactive: boolean;
  /** False for a responsible party who is not a patient of the practice. */
  isPatient: boolean;
  firstName: string;
  lastName: string;
  /** YYYY-MM-DD, or blank when the EHR gave none */
  dateOfBirth: string;
  email: string;
  phone: string;
  address: { line1: string; city: string; state: string; zip: string };
}

/** A row from the EHR's patient search, before the full record is read. */
export interface PatientRow {
  id: number | string;
  firstName: string;
  lastName: string;
  /** As the EHR wrote it, e.g. 8/8/1973. */
  dateOfBirth: string;
  phone: string;
  address: string;
  mrn: string;
  inactive: boolean;
  isPatient: boolean;
}

export interface SearchDeps {
  /** The EHR's own search. Read-only. `total` is how many matched, which can be more than `rows`. */
  findRows(q: PatientQuery): Promise<{ rows: PatientRow[]; total: number }>;
  /** The EHR's patient record, the same read its patient panel does. */
  fetchDetails(id: number): Promise<PatientDetails | null>;
}

/** Rows whose record is read (for email and address) and shown. More matches than this: the desk narrows the search. */
export const MAX_SHOWN = 25;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const blank = (s: string) => !s.trim();

export function queryProblem(q: PatientQuery): string | null {
  if (blank(q.firstName) && blank(q.lastName) && blank(q.dateOfBirth) && blank(q.phone) && blank(q.zip) && blank(q.mrn)) {
    return 'Enter at least one search detail, such as a last name.';
  }
  if ([q.firstName, q.lastName, q.phone, q.zip, q.mrn].some((v) => v.length > 50)) return 'A search detail is too long.';
  if (!blank(q.dateOfBirth) && !DATE.test(q.dateOfBirth)) return 'Enter the date of birth as YYYY-MM-DD.';
  return null;
}

/** The EHR writes 8/8/1973; the web app wants 1973-08-08. */
export function isoDate(us: string | null): string {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((us ?? '').trim());
  return m ? `${m[3]}-${m[1]!.padStart(2, '0')}-${m[2]!.padStart(2, '0')}` : '';
}

/** Finds patients the way the EHR's search does. Reads only. */
export async function searchEhrPatients(
  q: PatientQuery,
  deps: SearchDeps,
): Promise<{ patients: PatientHit[]; total: number; unreadable: number }> {
  const problem = queryProblem(q);
  if (problem) throw new Error(problem);

  const { rows, total } = await deps.findRows(q);
  const patients: PatientHit[] = [];
  let unreadable = 0;
  for (const r of rows.slice(0, MAX_SHOWN)) {
    const id = Number(r.id);
    const d = Number.isFinite(id) ? await deps.fetchDetails(id).catch(() => null) : null;
    if (!d) unreadable += 1; // still listed, from what the search row says
    patients.push({
      id: String(r.id),
      mrn: r.mrn,
      inactive: r.inactive,
      isPatient: r.isPatient,
      firstName: r.firstName.trim(),
      lastName: r.lastName.trim(),
      dateOfBirth: isoDate(d?.dateOfBirth ?? null) || isoDate(r.dateOfBirth),
      email: d?.email ?? '',
      phone: d?.phone ?? r.phone,
      address: d
        ? { line1: d.address ?? '', city: d.city ?? '', state: d.state ?? '', zip: d.zip ?? '' }
        : { line1: r.address, city: '', state: '', zip: '' },
    });
  }
  return { patients, total: Math.max(total, rows.length), unreadable };
}

const usDate = (iso: string) => {
  const m = DATE.exec(iso);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : '';
};

/** The page's search box shows ( ) - : send ten digits the same way. */
const phoneText = (p: string) => {
  const d = p.replace(/\D/g, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d;
};

/**
 * The body the EHR's own patient search sends (captured from the live page). `template` is the body of the page's own
 * latest search, when there was one: its office and any field we do not set are kept, so we ask as the page asks.
 */
export function buildSearchBody(office: string, q: PatientQuery, template?: Record<string, unknown> | null) {
  // An MRN names one patient: when it is given, nothing else narrows (or wrongly empties) the search.
  if (q.mrn.trim()) q = { ...q, firstName: '', lastName: '', dateOfBirth: '', phone: '', zip: '' };
  return {
    HomeOffice: office,
    ...(template ?? {}),
    LastName: q.lastName.trim(),
    FirstName: q.firstName.trim(),
    DateOfBirth: usDate(q.dateOfBirth),
    PhoneNumber: phoneText(q.phone),
    ZipCode: q.zip.trim(),
    MRN: q.mrn.trim(),
    // "Show Responsible Party" lists people who are not patients; "Show Inactive" lists inactive ones.
    InActive: q.includeInactive,
    IsPatient: !q.includeResponsibleParty,
    Start: 0,
    Length: 100,
    Draw: 1,
    SortCriteria: [] as unknown[],
  };
}

/** Rows of the EHR's search answer ({ data: [...] }); rows without an id and a name are skipped. */
export function toRows(raw: unknown): { rows: PatientRow[]; total: number } {
  const r = raw as { data?: unknown; recordsFiltered?: unknown } | null;
  if (!Array.isArray(r?.data)) throw new Error('Eyefinity answered the search in a form we do not recognise.');
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const rows: PatientRow[] = [];
  for (const x of r.data as Record<string, unknown>[]) {
    if ((typeof x?.PatientId === 'number' || typeof x?.PatientId === 'string') && typeof x.FirstName === 'string' && typeof x.LastName === 'string') {
      rows.push({
        id: x.PatientId,
        firstName: x.FirstName,
        lastName: x.LastName,
        dateOfBirth: str(x.DateOfBirth),
        phone: str(x.Phone),
        address: str(x.Address),
        mrn: str(x.MRN),
        inactive: /^(true|yes|inactive|y)$/i.test(str(x.InActive)),
        isPatient: x.IsPatient !== false,
      });
    }
  }
  return { rows, total: typeof r.recordsFiltered === 'number' ? r.recordsFiltered : rows.length };
}

/**
 * Is this patient still in the EHR under this id, with this name and date of birth? Asked before an appointment is made
 * for a patient the desk matched earlier, so a merged, renamed or removed chart is caught. Reads only.
 */
export async function verifyEhrPatient(
  p: { id: string; firstName: string; lastName: string; dateOfBirth: string },
  deps: Pick<SearchDeps, 'findRows'>,
): Promise<{ found: boolean; mrn: string }> {
  const { rows } = await deps.findRows({
    firstName: p.firstName, lastName: p.lastName, dateOfBirth: p.dateOfBirth, phone: '', zip: '', mrn: '',
    includeInactive: true, includeResponsibleParty: false,
  });
  const hit = rows.find((r) => String(r.id) === p.id);
  return { found: !!hit, mrn: hit?.mrn ?? '' };
}
