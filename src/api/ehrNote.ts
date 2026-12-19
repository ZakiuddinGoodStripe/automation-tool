import { call, prepare, rejectToken, SendAppointmentsError, type SendDeps } from './sendAppointments';

const NOTE_MAX = 500;
const notePath = (id: string) => `/api/appointment-requests/${encodeURIComponent(id)}/ehr-note`;

/**
 * Tells the service why a booking stopped (so every desk sees it and it outlives this browser), or clears the note (`null`).
 * Text is cut to the service's 500 characters. Callers treat a failure as non-fatal.
 */
export async function sendEhrNote(id: string, note: { kind: 'error' | 'info'; text: string } | null, deps: SendDeps): Promise<void> {
  const target = await prepare(deps);
  const body = note ? { kind: note.kind, text: note.text.slice(0, NOTE_MAX) } : { kind: null, text: null };
  const res = await call(target, notePath(id), deps, { method: 'POST', body });
  await rejectToken(res, deps);
  if (!res.ok) throw new SendAppointmentsError(`The service did not take the note (HTTP ${res.status}).`);
}
