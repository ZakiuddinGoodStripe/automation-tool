import type { Appointment, AppointmentExport } from '../appointments/appointments';
import { validateEndpoint, type Settings } from '../settings/settings';

/** Everything that touches the browser or network, injected so this module is testable. */
export interface FetchDeps {
  loadSettings(): Promise<Settings>;
  /** Whether the extension has been granted access to the host behind this match pattern. */
  hasPermission(originPattern: string): Promise<boolean>;
  fetch: typeof fetch;
  /** Give up on the server after this long. Default 30 s. */
  timeoutMs?: number;
  /** "name/version", sent as X-Client so the server's log shows which build called. */
  client?: string;
}

/** Carries a message that is safe and useful to show the operator. Never contains request or response data. */
export class SendAppointmentsError extends Error {}
/** The service answered a claim with 404 or 409: this computer may not book the request. Not a network or sign-in problem. */
export class ClaimRefusedError extends SendAppointmentsError {}

export interface SendAppointmentsResult {
  /** HTTP status of the last call. */
  status: number;
  ms: number;
  /** Appointments we tried to send. */
  received: number | null;
  /** Check-ins the service accepted. */
  created: number | null;
  /** Always null: the service does not split saved check-ins into new and updated. */
  updated: number | null;
  /** Scheduled visits in the range that the read no longer had, which the service removed. Null when not a sync. */
  removed?: number | null;
  /** Appointments the service refused. */
  failed: number;
  /** Ids the service gave the saved check-ins; look one up with GET /api/patient-check-in/{id}. */
  checkInIds: number[];
}

/** The calendar shows "No Insurance Selected" when there is none. */
const hasInsurance = (v: string | null): boolean => Boolean(v && v.trim() && !/^no insurance/i.test(v.trim()));

const DEFAULT_TIMEOUT_MS = 30_000;
const LOGOUT_PATH = '/api/auth/logout';
/** chrome.storage.session key for the session token: cleared when the browser closes, never written to disk. */
export const TOKEN_KEY = 'appointmentsToken';

/** FetchDeps plus the session token, which lives in storage the background worker and side panel can reach but pages cannot. */
export interface SendDeps extends FetchDeps {
  getToken(): Promise<string | null>;
  /** null clears it. */
  setToken(token: string | null): Promise<void>;
}
const SYNC_PATH = '/api/patient-check-in/sync';
const OPTIONS_PATH = '/api/patient-check-in/static-options';

interface TextValue {
  text?: string | null;
  value?: string | null;
}

/** Body of POST /api/patient-check-in/save (PatientCheckInSaveModel). */
export interface CheckInPayload {
  patientCheckInId: 0;
  checkInDate: string;
  checkInTime: string;
  appointmentTime: string;
  firstName: string;
  lastName: string;
  /** The EHR's id. The service updates the check-in with this id instead of adding another, so resending is safe. */
  externalAppointmentId: string;
  /** The EHR patient id and the calendar resource (provider column) id; omitted when unknown. */
  externalPatientId?: string;
  ehrResourceId?: string;
  /** The provider's name in the calendar's Resource box; omitted when unknown. */
  ehrProvider?: string;
  /** Eyefinity's Confirmation Status (true = Confirmed); omitted when the calendar event does not carry it. */
  ehrConfirmed?: boolean;
  endTime: string;
  appointmentType: string;
  visionInsurance?: string;
  medicalInsurance?: string;
  note?: string;
  /** From the EHR patient record; omitted when unknown (the service keeps what it already has). */
  email?: string;
  phone?: string;
  dateOfBirth?: string;
  gender?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  paymentMode: string;
  serviceAmount: 0;
  manualAdjustmentAmount: 0;
  paidAmount: 0;
  insuranceAmount: 0;
}

/** paymentMode is required by the service but the calendar has no such field: pick from the service's own list. */
export function pickPaymentMode(options: TextValue[], insured: boolean): string {
  const label = (o: TextValue) => (o.value || o.text || '').trim();
  const usable = options.filter((o) => label(o));
  const wanted = insured ? /insur/i : /cash|self|patient/i;
  const match = usable.find((o) => wanted.test(`${o.text ?? ''} ${o.value ?? ''}`));
  return label(match ?? usable[0] ?? {});
}

export function toCheckIn(a: Appointment, paymentMode: string): CheckInPayload {
  return {
    patientCheckInId: 0,
    checkInDate: a.date,
    checkInTime: a.startTime,
    appointmentTime: a.startTime,
    firstName: a.firstName.slice(0, 50),
    lastName: a.lastName.slice(0, 50),
    externalAppointmentId: a.appointmentId.slice(0, 50),
    externalPatientId: a.patientId === null ? undefined : String(a.patientId).slice(0, 50),
    ehrResourceId: a.resourceId?.slice(0, 50) || undefined,
    ehrProvider: a.provider?.slice(0, 100) || undefined,
    ehrConfirmed: a.confirmed,
    endTime: a.endTime.slice(0, 10),
    appointmentType: a.appointmentType.slice(0, 100),
    visionInsurance: a.visionInsurance?.slice(0, 100) || undefined,
    medicalInsurance: a.medicalInsurance?.slice(0, 100) || undefined,
    note: a.note || undefined,
    email: a.patient?.email || undefined,
    phone: a.patient?.phone?.slice(0, 25) || undefined,
    dateOfBirth: a.patient?.dateOfBirth || undefined,
    gender: a.patient?.gender || undefined,
    address: a.patient?.address || undefined,
    city: a.patient?.city || undefined,
    state: a.patient?.state || undefined,
    zip: a.patient?.zip || undefined,
    paymentMode: paymentMode.slice(0, 25),
    serviceAmount: 0,
    manualAdjustmentAmount: 0,
    paidAmount: 0,
    insuranceAmount: 0,
  };
}

interface Target {
  base: string;
  token: string;
}

async function prepareBase(deps: FetchDeps): Promise<string> {
  const settings = await deps.loadSettings();
  const endpoint = validateEndpoint(settings.appointmentsUrl, 'appointments service');
  if (!endpoint.ok) throw new SendAppointmentsError(`Settings: ${endpoint.error}`);
  if (!(await deps.hasPermission(endpoint.originPattern))) {
    throw new SendAppointmentsError(
      `ChartFill is not allowed to contact ${endpoint.host}. Open Settings and save the appointments service again to grant access.`,
    );
  }
  // The setting is the site address; the API paths are fixed.
  return new URL(endpoint.url).origin;
}

export async function prepare(deps: SendDeps): Promise<Target> {
  const base = await prepareBase(deps);
  const token = await deps.getToken();
  if (!token) throw new SendAppointmentsError('ChartFill is not connected. Sign in to the Dr. Priya web app (or refresh it) to connect.');
  return { base, token };
}

/** One call with timeout, bearer token, no cookies, no redirects. Network problems become operator-safe errors. */
export async function call(
  target: { base: string; token?: string },
  path: string,
  deps: FetchDeps,
  init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown },
): Promise<Response> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const host = new URL(target.base).host;
  try {
    return await deps.fetch(`${target.base}${path}`, {
      method: init.method,
      headers: {
        Accept: 'application/json',
        ...(deps.client ? { 'X-Client': deps.client } : {}),
        ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
      // Never follow a redirect: it could carry the token and the data to another host.
      redirect: 'error',
    });
  } catch {
    if (controller.signal.aborted) {
      throw new SendAppointmentsError(`The appointments service did not answer within ${Math.round(timeoutMs / 1000)} seconds. Nothing is confirmed as received.`);
    }
    throw new SendAppointmentsError(`Could not reach the appointments service at ${host}. Check the URL and your network.`);
  } finally {
    clearTimeout(timer);
  }
}

/** A 401 means the token is expired or revoked: forget it so the operator signs in again. */
export async function rejectToken(res: Response, deps: SendDeps): Promise<void> {
  if (res.status === 401) {
    await deps.setToken(null);
    throw new SendAppointmentsError('ChartFill is not connected. Sign in to the Dr. Priya web app (or refresh it) to connect.');
  }
  if (res.status === 403) throw new SendAppointmentsError('The appointments service refused this sign-in (HTTP 403).');
}

/** Ends the session on the server (204). Best effort: the caller clears its own copy of the token either way. */
export async function signOut(deps: SendDeps): Promise<void> {
  const token = await deps.getToken();
  if (!token) return;
  const base = await prepareBase(deps);
  await call({ base, token }, LOGOUT_PATH, deps, { method: 'POST' });
}

async function loadPaymentModes(target: Target, deps: SendDeps): Promise<TextValue[]> {
  const res = await call(target, OPTIONS_PATH, deps, { method: 'GET' });
  await rejectToken(res, deps);
  if (!res.ok) throw new SendAppointmentsError(`Could not read the service's payment options (HTTP ${res.status}).`);
  try {
    const body = (await res.json()) as { lstPaymentMode?: TextValue[] | null };
    return Array.isArray(body.lstPaymentMode) ? body.lstPaymentMode : [];
  } catch {
    return [];
  }
}

/**
 * Sends the whole calendar read in one call. The service treats the range as complete: scheduled visits in it that are
 * missing from the read are removed (for the read's provider only), so an empty read is sent too and callers must never pass a partial one.
 * Runs in the background worker only, so the token never reaches the page.
 */
export async function sendAppointments(payload: AppointmentExport, deps: SendDeps): Promise<SendAppointmentsResult> {
  const target = await prepare(deps);
  const started = Date.now();
  const modes = payload.appointments.length > 0 ? await loadPaymentModes(target, deps) : [];
  const body = {
    from: payload.from,
    to: payload.to,
    // Only the provider the read was made for can be seen missing; without one the service removes nothing.
    ...(payload.provider ? { provider: payload.provider } : {}),
    // How old the reading is, so a visit booked while it was being read is not taken for removed. Both times are this
    // PC's clock, so it does not matter if that clock is wrong.
    readAgeMs: Math.max(0, Date.now() - Date.parse(payload.exportedAt)),
    // Eyefinity's service types; the service keeps its stored list when none are sent.
    appointments: payload.appointments.map((a) =>
      toCheckIn(a, pickPaymentMode(modes, hasInsurance(a.medicalInsurance) || hasInsurance(a.visionInsurance))),
    ),
  };
  const res = await call(target, SYNC_PATH, deps, { method: 'POST', body });
  await rejectToken(res, deps);
  if (!res.ok) {
    throw new SendAppointmentsError(`The appointments service reported an error (HTTP ${res.status}). Nothing is confirmed as received; you can send again.`);
  }
  let answer: { received?: unknown; saved?: unknown; removed?: unknown; failed?: unknown; checkInIds?: unknown };
  try {
    answer = (await res.json()) as typeof answer;
  } catch {
    answer = {};
  }
  const count = (v: unknown) => (typeof v === 'number' ? v : 0);
  const saved = count(answer.saved);
  const failed = count(answer.failed);
  if (payload.appointments.length > 0 && saved === 0 && failed > 0) {
    throw new SendAppointmentsError(`The appointments service refused all ${failed} appointment(s) (HTTP ${res.status}).`);
  }
  const checkInIds = Array.isArray(answer.checkInIds) ? answer.checkInIds.filter((n): n is number => typeof n === 'number') : [];
  return {
    status: res.status,
    ms: Date.now() - started,
    received: count(answer.received),
    created: saved,
    updated: null,
    removed: count(answer.removed),
    failed,
    checkInIds,
  };
}

/** Checks URL, sign-in and permission end to end with a read-only call: no patient data is sent and nothing is created. */
export async function testAppointmentsConnection(deps: SendDeps): Promise<SendAppointmentsResult> {
  const target = await prepare(deps);
  const started = Date.now();
  const res = await call(target, OPTIONS_PATH, deps, { method: 'GET' });
  await rejectToken(res, deps);
  if (res.status >= 500) throw new SendAppointmentsError(`The appointments service reported an error (HTTP ${res.status}).`);
  if (!res.ok) throw new SendAppointmentsError(`The appointments service refused the request (HTTP ${res.status}).`);
  return { status: res.status, ms: Date.now() - started, received: null, created: null, updated: null, failed: 0, checkInIds: [] };
}
