import type { PendingRequest } from '../appointments/pendingRequests';
import { call, prepare, rejectToken, SendAppointmentsError, type SendDeps } from './sendAppointments';

const LIST_PATH = '/api/appointment-requests?status=approved,move_in_ehr,cancel_in_ehr';
const scheduledPath = (id: string) => `/api/appointment-requests/${encodeURIComponent(id)}/scheduled`;
const cancelledPath = (id: string) => `/api/appointment-requests/${encodeURIComponent(id)}/cancelled`;

/**
 * What waits to be done in the EHR, by appointment day and time: bookings to create, visits to move, visits to cancel.
 * Uses the same service and FrontDesk sign-in as the calendar sync.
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

/** Tells the service the request now exists in the EHR, under this EHR appointment id. Safe to repeat. */
export async function markRequestScheduled(id: string, externalAppointmentId: string, deps: SendDeps): Promise<void> {
  const target = await prepare(deps);
  const res = await call(target, scheduledPath(id), deps, {
    method: 'POST',
    body: { externalAppointmentId: externalAppointmentId.slice(0, 50) },
  });
  await rejectToken(res, deps);
  if (res.status === 404) throw new SendAppointmentsError('The service no longer has this request.');
  if (res.status === 409) throw new SendAppointmentsError('The service says this request was changed (moved or cancelled) meanwhile. Press Refresh.');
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
