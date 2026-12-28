import type { FieldRequest, FieldResponse } from './capture/types';
import type { FieldResult } from './capture/applyWrites';
import type { Appointment, AppointmentExport } from './appointments/appointments';
import type { SendAppointmentsResult } from './api/sendAppointments';
import type { PendingRequest } from './appointments/pendingRequests';
import type { PatientHit, PatientQuery } from './patientSearch/patientSearch';
import type { ShadedTime } from './calendar/openSlot';
import type { ExamWritebackItem } from './api/examWriteback';
import type { ChartKey } from './patientUpdate/chart';

/** The existing patient's Demographics page: read it, or type changed values into it and press Save once. */
export type ReadChartRequest = { type: 'READ_CHART' };
export type SaveChartRequest = { type: 'SAVE_CHART'; values: [ChartKey, string][] };
export type SaveChartResponse = { ok: boolean; pressed: boolean; error?: string };

/** Background -> Eyefinity tab: the open appointment dialog's Appointment Note; with `set`, set it first. Nothing is saved. */
export type VisitNoteRequest = { type: 'VISIT_NOTE'; set?: string };
export type VisitNoteResponse = { ok: true; value: string; maxLength: number } | { ok: false; error: string };
export const isVisitNoteRequest = (message: unknown): message is VisitNoteRequest => (message as { type?: unknown } | null)?.type === 'VISIT_NOTE';

/** Web app -> background (through webapp-bridge.content.ts): an existing patient's details, read from their chart. */
export type ReadPatientRequest = { type: 'READ_PATIENT'; patientId: string };
export interface PatientDetailsRead {
  birthSex: string | null;
  phoneType: string | null;
  referredBy: string | null;
  language: string | null;
  preferredContact: string | null;
}
export type ReadPatientResponse = { ok: true; details: PatientDetailsRead } | { ok: false; error: string };
export const isReadPatientRequest = (message: unknown): message is ReadPatientRequest => {
  const r = message as { type?: unknown; patientId?: unknown } | null;
  return r?.type === 'READ_PATIENT' && typeof r.patientId === 'string' && /^\d{1,20}$/.test(r.patientId);
};

export const isReadChartRequest = (message: unknown): message is ReadChartRequest => (message as { type?: unknown } | null)?.type === 'READ_CHART';
export const isSaveChartRequest = (message: unknown): message is SaveChartRequest => (message as { type?: unknown } | null)?.type === 'SAVE_CHART';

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
  /** Keys whose drop-down is set even when it already holds another value (a default the page chose itself). Never the time. */
  overwrite?: string[];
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
  | { ok: true; appointments: Appointment[]; incompleteWeeks: string[]; lookupFailures?: number; provider?: string }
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
  /** The request's appointment slot as the extension filled it. */
  slot: PendingRequest['appointment'];
  /** For a new booking: the Confirmation Status ticked in the EHR. */
  confirmation?: 'not_confirmed' | 'confirmed';
}

export type MarkRequestScheduledResponse = { ok: true } | { ok: false; error: string };

export function isMarkRequestScheduledRequest(message: unknown): message is MarkRequestScheduledRequest {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { type?: unknown }).type === 'MARK_REQUEST_SCHEDULED' &&
    typeof (message as { id?: unknown }).id === 'string' &&
    typeof (message as { externalAppointmentId?: unknown }).externalAppointmentId === 'string' &&
    typeof (message as { slot?: unknown }).slot === 'object' &&
    (message as { slot?: unknown }).slot !== null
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
  endTime?: string; // HH:mm
}
// retry = nothing was opened or saved and trying again later may work.
export type OpenSlotResponse = { ok: true } | { ok: false; error: string; retry?: boolean };
export const isOpenSlotRequest = (m: unknown): m is OpenSlotRequest => {
  const r = m as Record<string, unknown> | null;
  return (
    typeof r === 'object' && r !== null && r.type === 'OPEN_SLOT' &&
    typeof r.provider === 'string' && typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) &&
    typeof r.startTime === 'string' && /^\d{2}:\d{2}$/.test(r.startTime) &&
    (r.endTime === undefined || (typeof r.endTime === 'string' && /^\d{2}:\d{2}$/.test(r.endTime)))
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

/** Background -> Eyefinity tab: read what the Add Appointment dialog's Service type, Duration and Time show now (read-only). */
export interface ReadApptFieldsRequest {
  type: 'READ_APPT_FIELDS';
}
export type ReadApptFieldsResponse =
  | { ok: true; open: boolean; type: string; typeValue: string; duration: string; durationValue: string; time: string }
  | { ok: false; error: string };
export const isReadApptFieldsRequest = (m: unknown): m is ReadApptFieldsRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'READ_APPT_FIELDS';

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
  /** The person on the card: the page clicks the row only if the table still shows exactly them. */
  want: { last: string; first: string; dob: string };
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
  /** Read the calendar although the Add Appointment dialog is showing (after Save, to see whether the visit was saved). Only with `switchProvider` false, so nothing in the dialog is touched. */
  whileDialogOpen?: boolean;
}
/** `open`: the times the provider takes appointments that day (HH:mm ranges); null when the calendar showed no areas. */
export type ReadDayResponse =
  | { ok: true; appointments: Appointment[]; areas: ShadedTime[] | null }
  | { ok: false; error: string };
export const isReadDayRequest = (m: unknown): m is ReadDayRequest => {
  const r = m as Record<string, unknown> | null;
  return (
    typeof r === 'object' && r !== null && r.type === 'READ_DAY' &&
    typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) &&
    typeof r.provider === 'string' && typeof r.switchProvider === 'boolean' &&
    (r.whileDialogOpen === undefined || typeof r.whileDialogOpen === 'boolean')
  );
};

/**
 * Where one Eyefinity visit is, by its id, over a range of days and among EVERY provider's visits (to see that a visit
 * the desk moved or cancelled is really gone from its old place). `found` is null only when the whole range was read.
 */
export interface FindVisitRequest {
  type: 'FIND_VISIT';
  appointmentId: string;
  from: string; // yyyy-mm-dd
  to: string; // yyyy-mm-dd
}
export type FindVisitResponse =
  | { ok: true; found: { date: string; startTime: string; resourceId: string | null; note?: string } | null }
  | { ok: false; error: string };
export const isFindVisitRequest = (m: unknown): m is FindVisitRequest => {
  const r = m as Record<string, unknown> | null;
  return (
    typeof r === 'object' && r !== null && r.type === 'FIND_VISIT' &&
    typeof r.appointmentId === 'string' && r.appointmentId !== '' &&
    typeof r.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.from) &&
    typeof r.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.to)
  );
};

/** Web app -> extension: a provider's visits on a day, for the booking clash check (times, type and name only). */
export interface ReadEhrDayRequest {
  type: 'READ_EHR_DAY';
  date: string;
  provider: string;
}
export type ReadEhrDayResponse =
  | { ok: true; visits: { startTime: string; endTime: string; type: string; patient: string; flags: string[]; id: string }[]; areas: ShadedTime[] | null }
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

/**
 * Side panel -> Eyefinity tab: tick one of the Add Appointment dialog's Confirmation Status radios, found by its label
 * ("Not Confirmed", "Confirmed"). The dialog defaults to Confirmed.
 */
export interface SetConfirmationRequest {
  type: 'SET_CONFIRMATION';
  label: 'Not Confirmed' | 'Confirmed';
}
export type SetConfirmationResponse = { ok: true } | { ok: false; error: string };
export const isSetConfirmationRequest = (m: unknown): m is SetConfirmationRequest => {
  const r = m as Record<string, unknown> | null;
  return typeof r === 'object' && r !== null && r.type === 'SET_CONFIRMATION' && (r.label === 'Not Confirmed' || r.label === 'Confirmed');
};

/**
 * Side panel -> Eyefinity tab: press Eyefinity's own Save on the form that is showing (Add New Patient or Add Appointment),
 * then wait for that form to close. Pressed once; never retried, so a slow page cannot make a second patient or visit.
 */
export interface PressSaveRequest {
  type: 'PRESS_SAVE';
  form: 'patient' | 'appointment';
}
/** `pressed`: Save was clicked. `blocked`: a validation warning that a person must answer is showing, so nothing is saved yet. */
export type PressSaveResponse = { ok: true } | { ok: false; error: string; pressed: boolean; blocked?: boolean };
export const isPressSaveRequest = (m: unknown): m is PressSaveRequest => {
  const r = m as Record<string, unknown> | null;
  return typeof r === 'object' && r !== null && r.type === 'PRESS_SAVE' && (r.form === 'patient' || r.form === 'appointment');
};

/**
 * Runner -> Eyefinity tab: press "Schedule appointment" on the Appointment Validation dialog once more, when the first
 * press was ignored and the calendar shows no visit. Does not press Save. Answered with a PressSaveResponse.
 */
export interface PressScheduleRequest {
  type: 'PRESS_SCHEDULE';
}
export const isPressScheduleRequest = (m: unknown): m is PressScheduleRequest => {
  const r = m as Record<string, unknown> | null;
  return typeof r === 'object' && r !== null && r.type === 'PRESS_SCHEDULE';
};

/**
 * Side panel (through the runner) -> Eyefinity tab: close the Add Appointment dialog without saving, by pressing its own
 * Cancel once. `wasOpen` is false when the dialog was not showing. Never picks between several possible buttons.
 */
export interface CloseApptDialogRequest {
  type: 'CLOSE_APPT_DIALOG';
}
export type CloseApptDialogResponse = { ok: true; wasOpen: boolean } | { ok: false; error: string };
export const isCloseApptDialogRequest = (m: unknown): m is CloseApptDialogRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'CLOSE_APPT_DIALOG';

/** Web app -> background: do this request's Eyefinity task now (a new booking, or a Confirmation Status to change). */
export interface BookInEhrRequest {
  type: 'BOOK_IN_EHR';
  id: string;
}
export type BookInEhrResponse = { ok: true } | { ok: false; error: string };
export const isBookInEhrRequest = (m: unknown): m is BookInEhrRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'BOOK_IN_EHR' && typeof (m as { id?: unknown }).id === 'string';

/**
 * Side panel or web app (through the bridge) -> background: sync the calendar now. With `wait` the reply comes when the
 * sync is over (at most 90 s): `synced` is true only if this call's sync reached the server; `text` says why not.
 */
export interface SyncCalendarNowRequest {
  type: 'SYNC_CALENDAR_NOW';
  wait?: boolean;
}
export type SyncCalendarNowResponse = { ok: true; synced: boolean; text?: string } | { ok: false; error: string };
export const isSyncCalendarNowRequest = (m: unknown): m is SyncCalendarNowRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'SYNC_CALENDAR_NOW' && ['undefined', 'boolean'].includes(typeof (m as { wait?: unknown }).wait);

/** Side panel -> background: run this request's Eyefinity task now. `refill` starts a booking over (Fill again). */
export interface RunEhrTaskRequest {
  type: 'RUN_EHR_TASK';
  id: string;
  refill?: boolean;
}
export const isRunEhrTaskRequest = (m: unknown): m is RunEhrTaskRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'RUN_EHR_TASK' && typeof (m as { id?: unknown }).id === 'string';

/** Side panel -> background: stop this half-done booking. Undoes only ChartFill's own work; never cancels the patient's request. */
export interface StopEhrTaskRequest {
  type: 'STOP_EHR_TASK';
  id: string;
}
export type StopEhrTaskResponse = { ok: true } | { ok: false; error: string };
export const isStopEhrTaskRequest = (m: unknown): m is StopEhrTaskRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'STOP_EHR_TASK' && typeof (m as { id?: unknown }).id === 'string' && (m as { id: string }).id.length > 0;

/** Web app -> background: where this request's Eyefinity task stands. */
export interface EhrTaskStatusRequest {
  type: 'EHR_TASK_STATUS';
  id: string;
}
export type EhrTaskStatusResponse =
  | {
      ok: true;
      state: 'queued' | 'working' | 'stopped' | 'none';
      text?: string;
      /** Set only while a booking waits for its automatic retry: when it runs again, ms since epoch. */
      retryAt?: number;
    }
  | { ok: false; error: string };
export const isEhrTaskStatusRequest = (m: unknown): m is EhrTaskStatusRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'EHR_TASK_STATUS' && typeof (m as { id?: unknown }).id === 'string';

/** Side panel -> background: the visit's Confirmation Status in the EHR is now this; tell the service. */
export interface MarkEhrConfirmationRequest {
  type: 'MARK_EHR_CONFIRMATION';
  id: string;
  confirmation: 'not_confirmed' | 'confirmed';
}
export type MarkEhrConfirmationResponse = { ok: true } | { ok: false; error: string };
export const isMarkEhrConfirmationRequest = (m: unknown): m is MarkEhrConfirmationRequest => {
  const r = m as Record<string, unknown> | null;
  return (
    typeof r === 'object' && r !== null && r.type === 'MARK_EHR_CONFIRMATION' && typeof r.id === 'string' &&
    (r.confirmation === 'not_confirmed' || r.confirmation === 'confirmed')
  );
};

/** Side panel -> Eyefinity tab: open an existing appointment's dialog by its calendar id (as a double-click on it does). */
export interface OpenVisitRequest {
  type: 'OPEN_VISIT';
  appointmentId: string;
}
export type OpenVisitResponse = { ok: true } | { ok: false; error: string };
export const isOpenVisitRequest = (m: unknown): m is OpenVisitRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'OPEN_VISIT' && typeof (m as { appointmentId?: unknown }).appointmentId === 'string';

/**
 * Side panel -> Eyefinity tab: cancel the OLD visit of a move with Eyefinity's own Cancel Appointment. Sent only by the
 * runner, once the new visit is on the calendar. `ok` means Yes was pressed; the calendar says whether it is gone.
 */
export interface CancelVisitRequest {
  type: 'CANCEL_VISIT';
  appointmentId: string;
  lastName: string;
  provider: string;
  date: string; // yyyy-mm-dd
  startTime: string; // HH:mm
}
export type CancelVisitResponse = { ok: true } | { ok: false; error: string };
export const isCancelVisitRequest = (m: unknown): m is CancelVisitRequest => {
  const r = m as Record<string, unknown> | null;
  return (
    typeof r === 'object' && r !== null && r.type === 'CANCEL_VISIT' &&
    [r.appointmentId, r.lastName, r.provider].every((x) => typeof x === 'string' && x !== '') &&
    typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) &&
    typeof r.startTime === 'string' && /^\d{2}:\d{2}$/.test(r.startTime)
  );
};

/** Web app -> background: open Eyefinity's calendar in its own window, or bring that window forward if it is already open. */
export interface OpenEyefinityRequest {
  type: 'OPEN_EYEFINITY';
}
export type OpenEyefinityResponse = { ok: true; opened: boolean } | { ok: false; error: string };
export const isOpenEyefinityRequest = (m: unknown): m is OpenEyefinityRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'OPEN_EYEFINITY';

/** Web app page bridge -> background: "this tab is the web app" (the background remembers its id so Connect can reload it). */
export interface WebappTabRequest {
  type: 'WEBAPP_TAB';
}
export const isWebappTabRequest = (m: unknown): m is WebappTabRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'WEBAPP_TAB';

/** Side panel -> background: reload and show the web app's tab, so it links the extension when staff are signed in. */
export interface ConnectWebappRequest {
  type: 'CONNECT_WEBAPP';
}
export type ConnectWebappResponse = { ok: true; result: 'reloaded' | 'not-found' } | { ok: false; error: string };
export const isConnectWebappRequest = (m: unknown): m is ConnectWebappRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'CONNECT_WEBAPP';

/** Web app -> background (through webapp-bridge.content.ts): hand over the Extension session the web app got when staff signed in. */
export interface LinkSessionRequest {
  type: 'LINK_SESSION';
  token: string;
}
export type LinkSessionResponse = { ok: true } | { ok: false; error: string };
export const MAX_LINK_TOKEN_LENGTH = 200;
export const isLinkSessionRequest = (m: unknown): m is LinkSessionRequest => {
  if (typeof m !== 'object' || m === null || (m as { type?: unknown }).type !== 'LINK_SESSION') return false;
  const token = (m as { token?: unknown }).token;
  return typeof token === 'string' && token.length > 0 && token.length <= MAX_LINK_TOKEN_LENGTH;
};

/** Web app -> background: does the extension hold an API token (is it linked)? */
export interface LinkStatusRequest {
  type: 'LINK_STATUS';
}
export type LinkStatusResponse = { ok: true; linked: boolean } | { ok: false; error: string };
export const isLinkStatusRequest = (m: unknown): m is LinkStatusRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'LINK_STATUS';

/** Web app -> background: staff signed out; end the extension's session. */
export interface UnlinkSessionRequest {
  type: 'UNLINK_SESSION';
}
export type UnlinkSessionResponse = { ok: true } | { ok: false; error: string };
export const isUnlinkSessionRequest = (m: unknown): m is UnlinkSessionRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'UNLINK_SESSION';

/** Eyefinity sign-in page -> background: the login to type. Answered only to that page, once, shortly after Sync Eyefinity. */
export interface EyefinityLoginRequest {
  type: 'EYEFINITY_LOGIN';
}
export type EyefinityLoginResponse = { ok: true; login: { officeId: string; username: string; password: string } } | { ok: false; error: string };
export const isEyefinityLoginRequest = (m: unknown): m is EyefinityLoginRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'EYEFINITY_LOGIN';

/** Content script -> background: answer after `ms` (at most 5 s). The background's timers are not slowed down while a tab is hidden. */
export interface WakeAfterRequest {
  type: 'WAKE_AFTER';
  ms: number;
}
export const isWakeAfterRequest = (m: unknown): m is WakeAfterRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'WAKE_AFTER' && typeof (m as { ms?: unknown }).ms === 'number';

/** Side panel -> background: the finished exams waiting to be written into Eyefinity. */
export interface FetchExamWritebackRequest {
  type: 'FETCH_EXAM_WRITEBACK';
}
export type FetchExamWritebackResponse = { ok: true; items: ExamWritebackItem[] } | { ok: false; error: string };
export const isFetchExamWritebackRequest = (m: unknown): m is FetchExamWritebackRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'FETCH_EXAM_WRITEBACK';

/**
 * Side panel -> background: open this visit's Edit Exam page in a window of its own and fill it. Never presses
 * "Save and Price Exam"; the operator reviews and does that.
 */
export interface FillExamRequest {
  type: 'FILL_EXAM';
  visitId: string;
}
/** `values`: what was sent to the form, after provider resolution; the background keeps it, the panel never gets it. */
export type FillExamResponse =
  | { ok: true; report: FillReport; problems: string[]; values: Record<string, string | boolean | string[] | null> }
  | { ok: false; error: string };
export const isFillExamRequest = (m: unknown): m is FillExamRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'FILL_EXAM' && typeof (m as { visitId?: unknown }).visitId === 'string';

/** Side panel -> background: the operator says this exam was saved in Eyefinity (the fallback when the save is not noticed); tell the service. */
export interface MarkExamSavedRequest {
  type: 'MARK_EXAM_SAVED';
  visitId: string;
}
export type MarkExamSavedResponse = { ok: true } | { ok: false; error: string };
export const isMarkExamSavedRequest = (m: unknown): m is MarkExamSavedRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'MARK_EXAM_SAVED' && typeof (m as { visitId?: unknown }).visitId === 'string';

/** Content script (Edit Exam page) -> background: "Save and Price Exam" was clicked. Fire and forget. */
export interface ExamSaveClickedMessage {
  type: 'EXAM_SAVE_CLICKED';
}
export const isExamSaveClickedMessage = (m: unknown): m is ExamSaveClickedMessage =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'EXAM_SAVE_CLICKED';

/** Side panel / web app -> background: what the extension remembers of this visit's fill (never the values). */
export interface ExamFillStatusRequest {
  type: 'EXAM_FILL_STATUS';
  visitId: string;
}
export type ExamFillStatusResponse =
  | { ok: true; state: null | { report: FillReport; problems: string[]; savedAt?: number; saveError?: string } }
  | { ok: false; error: string };
export const isExamFillStatusRequest = (m: unknown): m is ExamFillStatusRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'EXAM_FILL_STATUS' && typeof (m as { visitId?: unknown }).visitId === 'string';

/** Side panel / web app -> background: take the saved mark back (the exam was not really saved). */
export interface UndoExamSavedRequest {
  type: 'UNDO_EXAM_SAVED';
  visitId: string;
}
export type UndoExamSavedResponse = { ok: true } | { ok: false; error: string };
export const isUndoExamSavedRequest = (m: unknown): m is UndoExamSavedRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'UNDO_EXAM_SAVED' && typeof (m as { visitId?: unknown }).visitId === 'string';

/**
 * Background -> Eyefinity tab (Edit Exam): wait for the form, add the missing Procedure/PQRS rows, and resolve the provider
 * name the server sent to the one matching Provider option. Fills nothing else.
 */
export interface PrepareExamRequest {
  type: 'PREPARE_EXAM';
  provider?: string;
  procedureRows: number;
  pqrsRows: number;
}
export type PrepareExamResponse =
  | { ok: true; provider?: { ok: true; text: string } | { ok: false; problem: string }; problems: string[] }
  | { ok: false; error: string };
export const isPrepareExamRequest = (m: unknown): m is PrepareExamRequest =>
  typeof m === 'object' && m !== null && (m as { type?: unknown }).type === 'PREPARE_EXAM';
