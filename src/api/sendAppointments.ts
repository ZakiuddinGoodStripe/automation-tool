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
}

/** Carries a message that is safe and useful to show the operator. Never contains request or response data. */
export class SendAppointmentsError extends Error {}

export interface SendAppointmentsResult {
  /** HTTP status of the last call. */
  status: number;
  ms: number;
  /** Appointments we tried to send. */
  received: number | null;
  /** Check-ins the service accepted. */
  created: number | null;
  /** Always null: the service has no separate "updated" answer for a new check-in. */
  updated: number | null;
  /** Appointments the service refused. */
  failed: number;
  /** Ids the service gave the saved check-ins; look one up with GET /api/patient-check-in/{id}. */
  checkInIds: number[];
}

/** The calendar shows "No Insurance Selected" when there is none. */
const hasInsurance = (v: string | null): boolean => Boolean(v && v.trim() && !/^no insurance/i.test(v.trim()));

const DEFAULT_TIMEOUT_MS = 30_000;
const LOGIN_PATH = '/api/auth/login';
/** chrome.storage.session key for the FrontDesk session token: cleared when the browser closes, never written to disk. */
export const TOKEN_KEY = 'appointmentsToken';

/** FetchDeps plus the session token, which lives in storage the background worker and side panel can reach but pages cannot. */
export interface SendDeps extends FetchDeps {
  getToken(): Promise<string | null>;
  /** null clears it. */
  setToken(token: string | null): Promise<void>;
}
const SAVE_PATH = '/api/patient-check-in/save';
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
  status: string;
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
    endTime: a.endTime.slice(0, 10),
    appointmentType: a.appointmentType.slice(0, 100),
    visionInsurance: a.visionInsurance?.slice(0, 100) || undefined,
    medicalInsurance: a.medicalInsurance?.slice(0, 100) || undefined,
    note: a.note || undefined,
    email: a.patient?.email || undefined,
    phone: a.patient?.phone || undefined,
    dateOfBirth: a.patient?.dateOfBirth || undefined,
    gender: a.patient?.gender || undefined,
    address: a.patient?.address || undefined,
    city: a.patient?.city || undefined,
    state: a.patient?.state || undefined,
    zip: a.patient?.zip || undefined,
    paymentMode: paymentMode.slice(0, 25),
    status: (a.status[0] ?? 'Scheduled').slice(0, 25),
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
  if (!token) throw new SendAppointmentsError('Sign in to the appointments service in Settings first.');
  return { base, token };
}

/** One call with timeout, bearer token, no cookies, no redirects. Network problems become operator-safe errors. */
export async function call(
  target: { base: string; token?: string },
  path: string,
  deps: FetchDeps,
  init: { method: 'GET' | 'POST'; body?: unknown },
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
    throw new SendAppointmentsError('Your appointments sign-in has ended. Sign in again in Settings.');
  }
  if (res.status === 403) throw new SendAppointmentsError('The appointments service refused this sign-in (HTTP 403).');
}

/** Signs in as FrontDesk with the operator's code and keeps the session token. The code is not stored. */
export async function signIn(code: string, deps: SendDeps): Promise<void> {
  const base = await prepareBase(deps);
  const res = await call({ base }, LOGIN_PATH, deps, { method: 'POST', body: { role: 'FrontDesk', code } });
  if (res.status === 401) throw new SendAppointmentsError('Wrong code, or sign-in is locked for a few minutes after too many tries.');
  if (res.status === 429) throw new SendAppointmentsError('Too many sign-in attempts. Wait a minute and try again.');
  if (!res.ok) throw new SendAppointmentsError(`The appointments service could not sign you in (HTTP ${res.status}).`);
  let token: unknown;
  try {
    token = ((await res.json()) as { token?: unknown }).token;
  } catch {
    token = undefined;
  }
  if (typeof token !== 'string' || !token) throw new SendAppointmentsError('The appointments service sent an unexpected sign-in answer.');
  await deps.setToken(token);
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
 * Sends each appointment as one patient check-in. A refused appointment is counted and the rest still go;
 * an expired sign-in stops everything. Runs in the background worker only, so the token never reaches the page.
 */
export async function sendAppointments(payload: AppointmentExport, deps: SendDeps): Promise<SendAppointmentsResult> {
  const target = await prepare(deps);
  const started = Date.now();
  if (payload.appointments.length === 0) {
    return { status: 200, ms: 0, received: 0, created: 0, updated: null, failed: 0, checkInIds: [] };
  }

  const modes = await loadPaymentModes(target, deps);
  let created = 0;
  let failed = 0;
  const checkInIds: number[] = [];
  let status = 200;
  for (const a of payload.appointments) {
    const insured = hasInsurance(a.medicalInsurance) || hasInsurance(a.visionInsurance);
    const res = await call(target, SAVE_PATH, deps, { method: 'POST', body: toCheckIn(a, pickPaymentMode(modes, insured)) });
    await rejectToken(res, deps);
    status = res.status;
    if (res.status >= 500 && created === 0 && failed === 0) {
      throw new SendAppointmentsError(`The appointments service reported an error (HTTP ${res.status}). Nothing is confirmed as received; you can send again.`);
    }
    let accepted = res.ok;
    if (accepted) {
      try {
        const body = (await res.json()) as { objResponse?: unknown; objResponsePatientCheckIn?: unknown };
        accepted = body.objResponse === true;
        if (accepted && typeof body.objResponsePatientCheckIn === 'number') checkInIds.push(body.objResponsePatientCheckIn);
      } catch {
        accepted = false;
      }
    }
    if (accepted) created += 1;
    else failed += 1;
  }
  if (created === 0) {
    throw new SendAppointmentsError(`The appointments service refused all ${failed} appointment(s) (last HTTP ${status}).`);
  }
  return { status, ms: Date.now() - started, received: payload.appointments.length, created, updated: null, failed, checkInIds };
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
