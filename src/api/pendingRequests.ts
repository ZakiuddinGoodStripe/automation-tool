import type { PendingRequest } from '../appointments/pendingRequests';
import { call, prepare, rejectToken, SendAppointmentsError, type SendDeps } from './sendAppointments';

const LIST_PATH = '/api/appointment-requests?status=approved,move_in_ehr,cancel_in_ehr,confirm_in_ehr,note_in_ehr';
const scheduledPath = (id: string) => `/api/appointment-requests/${encodeURIComponent(id)}/scheduled`;
const cancelledPath = (id: string) => `/api/appointment-requests/${encodeURIComponent(id)}/cancelled`;
const ehrConfirmationPath = (id: string) => `/api/appointment-requests/${encodeURIComponent(id)}/ehr-confirmation`;

/**
 * What waits to be done in the EHR, by appointment day and time: bookings to create, visits to move, visits to cancel,
 * and visits whose Confirmation Status there must change or whose note is behind.
 * Uses the same service and Extension sign-in as the calendar sync.
 */
export async function listPendingRequests(deps: SendDeps): Promise<PendingRequest[]> {
  const target = await prepare(deps);
  const res = await call(target, LIST_PATH, deps, { method: 'GET' });
  await rejectToken(res, deps);
  if (!res.ok) throw new SendAppointmentsError(`Could not read the pending requests (HTTP ${res.status}).`);
  try {
    const body = (await res.json()) as { requests?: unknown };
    return Array.isArray(body.requests) ? (body.requests as PendingRequest[]) : [];
  } catch {
    throw new SendAppointmentsError('The appointments service sent an unexpected answer for the pending requests.');
  }
}

/**
 * Tells the service the request now exists in the EHR, under this EHR appointment id, and (for a new booking) which
 * Confirmation Status was ticked there. `slot` is the request's appointment slot as the extension filled it. Safe to repeat.
 */
export async function markRequestScheduled(
  id: string,
  externalAppointmentId: string,
  slot: PendingRequest['appointment'],
  deps: SendDeps,
  confirmation?: 'not_confirmed' | 'confirmed',
): Promise<void> {
  const target = await prepare(deps);
  const res = await call(target, scheduledPath(id), deps, {
    method: 'POST',
    body: {
      externalAppointmentId: externalAppointmentId.slice(0, 50),
      // Exactly as the extension read it, so the service can tell a slot staff changed meanwhile.
      slot: { type: slot.type, provider: slot.provider, date: slot.date, startTime: slot.startTime, endTime: slot.endTime, ...(slot.notes !== undefined ? { notes: slot.notes } : {}) },
      ...(confirmation ? { confirmation } : {}),
    },
  });
  await rejectToken(res, deps);
  if (res.status === 404) throw new SendAppointmentsError('The service no longer has this request.');
  if (res.status === 409) throw new SendAppointmentsError('The service says this request changed meanwhile. Press Refresh.');
  if (!res.ok) throw new SendAppointmentsError(`The service did not accept the update (HTTP ${res.status}). The Eyefinity appointment is saved; press the button again.`);
}

/** Tells the service the operator cancelled the visit in the EHR. Safe to repeat. */
export async function markRequestCancelled(id: string, deps: SendDeps): Promise<void> {
  const target = await prepare(deps);
  const res = await call(target, cancelledPath(id), deps, { method: 'POST' });
  await rejectToken(res, deps);
  if (res.status === 404) throw new SendAppointmentsError('The service no longer has this request.');
  if (res.status === 409) throw new SendAppointmentsError('The service says this request is no longer waiting to be cancelled. Press Refresh.');
  if (!res.ok) throw new SendAppointmentsError(`The service did not accept the update (HTTP ${res.status}). Press Check again.`);
}

/** Tells the service the visit's Confirmation Status in the EHR is now this (read back from the calendar). Safe to repeat. */
export async function markEhrConfirmation(id: string, confirmation: 'not_confirmed' | 'confirmed', deps: SendDeps): Promise<void> {
  const target = await prepare(deps);
  const res = await call(target, ehrConfirmationPath(id), deps, { method: 'POST', body: { confirmation } });
  await rejectToken(res, deps);
  if (res.status === 404) throw new SendAppointmentsError('The service no longer has this request.');
  if (res.status === 409) throw new SendAppointmentsError('The service says this visit was moved or cancelled meanwhile. Press Refresh.');
  if (!res.ok) throw new SendAppointmentsError(`The service did not accept the update (HTTP ${res.status}). Eyefinity is changed; press the button again.`);
}

/** Tells the service this note text (blank: removed) is now in the visit's Appointment Note. Safe to repeat. */
export async function markVisitNote(id: string, note: string, deps: SendDeps): Promise<void> {
  const target = await prepare(deps);
  const res = await call(target, `/api/appointment-requests/${encodeURIComponent(id)}/ehr-visit-note`, deps, { method: 'POST', body: { note } });
  await rejectToken(res, deps);
  if (res.status === 404) throw new SendAppointmentsError('The service no longer has this request.');
  if (res.status === 409) throw new SendAppointmentsError('The service says this visit was moved or cancelled meanwhile. Press Refresh.');
  if (!res.ok) throw new SendAppointmentsError(`The service did not accept the note (HTTP ${res.status}). Eyefinity is changed; press the button again.`);
}
