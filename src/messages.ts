import type { FieldRequest, FieldResponse } from './capture/types';
import type { FieldResult } from './capture/applyWrites';
import type { Appointment, AppointmentExport } from './appointments/appointments';
import type { SendAppointmentsResult } from './api/sendAppointments';
import type { PendingRequest } from './appointments/pendingRequests';
import type { PatientHit, PatientQuery } from './patientSearch/patientSearch';

export interface DetectFormRequest {
  type: 'DETECT_FORM';
}

export type DetectFormResponse = { formType: string | null };

export function isDetectFormRequest(message: unknown): message is DetectFormRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'DETECT_FORM'
  );
}

export interface CaptureSchemaRequest {
  type: 'CAPTURE_SCHEMA';
}

/** Why some configured keys aren't in the request; surfaced so gaps are visible, not silent. */
export interface CaptureReport {
  /** Fields discovered on the page before binding. */
  discovered: number;
  /** Keys whose label matched nothing on this page. */
  missing: string[];
  /** Keys that matched more than one field and were therefore not bound. */
  ambiguous: string[];
  /** key -> name shown to the operator. */
  labels: Record<string, string>;
}

export type CaptureSchemaResponse =
  | { ok: true; request: FieldRequest; report: CaptureReport }
  | { ok: false; error: string };

export function isCaptureSchemaRequest(message: unknown): message is CaptureSchemaRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'CAPTURE_SCHEMA'
  );
}

export interface ApplyFillRequest {
  type: 'APPLY_FILL';
  response: FieldResponse;
}

export interface FillReport {
  results: FieldResult[];
  /** Requested keys the data source had nothing for; the fields stay blank. */
  noData: string[];
  /** Keys that could not be bound to a single page field at capture time. */
  notBound: string[];
  /** key -> name shown to the operator, for keys that have no field result (no data, not bound). */
  labels: Record<string, string>;
}

export type ApplyFillResponse = { ok: true; report: FillReport } | { ok: false; error: string };

export function isApplyFillRequest(message: unknown): message is ApplyFillRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'APPLY_FILL'
  );
}

export interface FetchAppointmentsRequest {
  type: 'FETCH_APPOINTMENTS';
  /** Local dates, YYYY-MM-DD, inclusive. */
  from: string;
  to: string;
}

export type FetchAppointmentsResponse =
  | { ok: true; appointments: Appointment[]; incompleteWeeks: string[]; lookupFailures?: number }
  | { ok: false; error: string };

export function isFetchAppointmentsRequest(message: unknown): message is FetchAppointmentsRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'FETCH_APPOINTMENTS'
  );
}

export interface SendAppointmentsRequest {
  type: 'SEND_APPOINTMENTS';
  export: AppointmentExport;
}

export type SendAppointmentsResponse = ({ ok: true } & SendAppointmentsResult) | { ok: false; error: string };

export function isSendAppointmentsRequest(message: unknown): message is SendAppointmentsRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'SEND_APPOINTMENTS'
  );
}

export interface AppointmentsSignInRequest {
  type: 'APPOINTMENTS_SIGN_IN';
  code: string;
}

export type AppointmentsSignInResponse = { ok: true } | { ok: false; error: string };

export function isAppointmentsSignInRequest(message: unknown): message is AppointmentsSignInRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'APPOINTMENTS_SIGN_IN' &&
    typeof (message as { code?: unknown }).code === 'string'
  );
}

export interface TestAppointmentsConnectionRequest {
  type: 'TEST_APPOINTMENTS_CONNECTION';
}

export function isTestAppointmentsConnectionRequest(message: unknown): message is TestAppointmentsConnectionRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'TEST_APPOINTMENTS_CONNECTION'
  );
}

export interface FetchPendingRequestsRequest {
  type: 'FETCH_PENDING_REQUESTS';
}

export type FetchPendingRequestsResponse = { ok: true; requests: PendingRequest[] } | { ok: false; error: string };

export function isFetchPendingRequestsRequest(message: unknown): message is FetchPendingRequestsRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'FETCH_PENDING_REQUESTS'
  );
}

export interface MarkRequestScheduledRequest {
  type: 'MARK_REQUEST_SCHEDULED';
  id: string;
  externalAppointmentId: string;
}

export type MarkRequestScheduledResponse = { ok: true } | { ok: false; error: string };

export function isMarkRequestScheduledRequest(message: unknown): message is MarkRequestScheduledRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'MARK_REQUEST_SCHEDULED' &&
    typeof (message as { id?: unknown }).id === 'string' &&
    typeof (message as { externalAppointmentId?: unknown }).externalAppointmentId === 'string'
  );
}

/** Web app -> extension: look an existing patient up in the EHR (read-only). */
export interface SearchEhrPatientsRequest {
  type: 'SEARCH_EHR_PATIENTS';
  query: PatientQuery;
}

export type SearchEhrPatientsResponse =
  | { ok: true; patients: PatientHit[]; total: number; unreadable: number }
  | { ok: false; error: string };

export function isSearchEhrPatientsRequest(message: unknown): message is SearchEhrPatientsRequest {
  if (typeof message !== 'object' || message === null) return false;
  if ((message as { type?: unknown }).type !== 'SEARCH_EHR_PATIENTS') return false;
  const q = (message as { query?: Record<string, unknown> }).query;
  return (
    typeof q === 'object' &&
    q !== null &&
    ['firstName', 'lastName', 'dateOfBirth', 'phone', 'zip', 'mrn'].every((k) => typeof q[k] === 'string') &&
    typeof q.includeInactive === 'boolean' &&
    typeof q.includeResponsibleParty === 'boolean'
  );
}

/** Web app -> extension: can it search right now (an Eyefinity tab is open and signed in)? */
export interface EhrStatusRequest {
  type: 'EHR_STATUS';
}
export type EhrStatusResponse = { ok: true } | { ok: false; error: string };
export const isEhrStatusRequest = (m: unknown): m is EhrStatusRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'EHR_STATUS';

/** Side panel -> Eyefinity tab: is this matched patient still in the EHR under the same id, name and birth date? */
export interface VerifyEhrPatientRequest {
  type: 'VERIFY_EHR_PATIENT';
  patient: { id: string; firstName: string; lastName: string; dateOfBirth: string };
}
export type VerifyEhrPatientResponse = { ok: true; found: boolean; mrn: string } | { ok: false; error: string };
export function isVerifyEhrPatientRequest(m: unknown): m is VerifyEhrPatientRequest {
  const p = (m as { patient?: Record<string, unknown> } | null)?.patient;
  return (
    typeof m === 'object' &&
    m !== null &&
    (m as { type?: unknown }).type === 'VERIFY_EHR_PATIENT' &&
    typeof p === 'object' &&
    p !== null &&
    ['id', 'firstName', 'lastName', 'dateOfBirth'].every((k) => typeof p[k] === 'string')
  );
}

/** Side panel -> Eyefinity tab: open the calendar slot on the card (the way the operator would), so the Add Appointment dialog appears. */
export interface OpenSlotRequest {
  type: 'OPEN_SLOT';
  provider: string;
  date: string; // yyyy-mm-dd
  startTime: string; // HH:mm
}
export type OpenSlotResponse = { ok: true } | { ok: false; error: string };
export const isOpenSlotRequest = (m: unknown): m is OpenSlotRequest => {
  const r = m as Record<string, unknown> | null;
  return (
    typeof r === 'object' && r !== null && r.type === 'OPEN_SLOT' &&
    typeof r.provider === 'string' && typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) &&
    typeof r.startTime === 'string' && /^\d{2}:\d{2}$/.test(r.startTime)
  );
};

/** Side panel -> Eyefinity tab: press the Add Appointment dialog's "+ Patient", only if Eyefinity has enabled it. */
export interface ClickNewPatientRequest {
  type: 'CLICK_NEW_PATIENT';
}
export type ClickNewPatientResponse = { ok: true; state: 'clicked' | 'disabled' | 'absent' } | { ok: false; error: string };
export const isClickNewPatientRequest = (m: unknown): m is ClickNewPatientRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'CLICK_NEW_PATIENT';

/** Side panel -> Eyefinity tab: read which slot the open Add Appointment dialog is for (read-only). */
export interface ReadApptSlotRequest {
  type: 'READ_APPT_SLOT';
}
export type ReadApptSlotResponse = { ok: true; open: boolean; resource: string; date: string; time: string };
export const isReadApptSlotRequest = (m: unknown): m is ReadApptSlotRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'READ_APPT_SLOT';

/** Side panel -> Eyefinity tab: press the Add Appointment dialog's Search button and report what it found (never picks anyone). */
export interface ClickSearchRequest {
  type: 'CLICK_SEARCH';
}
export type ClickSearchResponse =
  | { ok: true; found: number; rows: { last: string; first: string; dob: string }[] }
  | { ok: false; error: string };

/** Side panel -> Eyefinity tab: click the single result row of the dialog's search (the panel has already checked it is the person). */
export interface SelectPatientRowRequest {
  type: 'SELECT_PATIENT_ROW';
}
export type SelectPatientRowResponse = { ok: true } | { ok: false; error: string };
export const isSelectPatientRowRequest = (m: unknown): m is SelectPatientRowRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'SELECT_PATIENT_ROW';
export const isClickSearchRequest = (m: unknown): m is ClickSearchRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'CLICK_SEARCH';

/** Side panel -> background: the operator cancelled the visit in the EHR; tell the service. */
export interface MarkRequestCancelledRequest {
  type: 'MARK_REQUEST_CANCELLED';
  id: string;
}
export type MarkRequestCancelledResponse = { ok: true } | { ok: false; error: string };
export const isMarkRequestCancelledRequest = (m: unknown): m is MarkRequestCancelledRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'MARK_REQUEST_CANCELLED' && typeof (m as { id?: unknown }).id === 'string';

/**
 * One provider's appointments on one day, from the Eyefinity calendar (read-only, no patient lookups, so it is quick).
 * Eyefinity loads one provider at a time: with `switchProvider` the bridge picks that provider in the Resource box first
 * (the side panel, while the operator works that visit); without it a calendar showing someone else is an error (the web
 * app, which must not change the operator's view).
 */
export interface ReadDayRequest {
  type: 'READ_DAY';
  date: string; // yyyy-mm-dd
  provider: string;
  switchProvider: boolean;
}
export type ReadDayResponse = { ok: true; appointments: Appointment[] } | { ok: false; error: string };
export const isReadDayRequest = (m: unknown): m is ReadDayRequest => {
  const r = m as Record<string, unknown> | null;
  return (
    typeof r === 'object' && r !== null && r.type === 'READ_DAY' &&
    typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) &&
    typeof r.provider === 'string' && typeof r.switchProvider === 'boolean'
  );
};

/** Web app -> extension: a provider's visits on a day, for the booking clash check (times, type and name only). */
export interface ReadEhrDayRequest {
  type: 'READ_EHR_DAY';
  date: string;
  provider: string;
}
export type ReadEhrDayResponse =
  | { ok: true; visits: { startTime: string; endTime: string; type: string; patient: string }[] }
  | { ok: false; error: string };
export const isReadEhrDayRequest = (m: unknown): m is ReadEhrDayRequest => {
  const r = m as Record<string, unknown> | null;
  return (
    typeof r === 'object' && r !== null && r.type === 'READ_EHR_DAY' &&
    typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && typeof r.provider === 'string'
  );
};

/** Side panel -> Eyefinity tab: is the calendar page still built the way ChartFill expects? Read-only. */
export interface CheckCalendarRequest {
  type: 'CHECK_CALENDAR';
}
export type CheckCalendarResponse = { ok: true; problems: string[] } | { ok: false; error: string };
export const isCheckCalendarRequest = (m: unknown): m is CheckCalendarRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'CHECK_CALENDAR';

/** Background -> side panel: the operator pressed ChartFill's keyboard shortcut. */
export interface ShortcutMessage {
  type: 'SHORTCUT_NEXT';
}
export const isShortcutMessage = (m: unknown): m is ShortcutMessage =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'SHORTCUT_NEXT';
