import { call, prepare, rejectToken, SendAppointmentsError, type SendDeps } from './sendAppointments';
import type { PatientUpdate } from '../patientUpdate/chart';

const PATH = '/api/patient-updates';

/** The changed patient details still waiting to be written into Eyefinity. */
export async function listPatientUpdates(deps: SendDeps): Promise<PatientUpdate[]> {
  const target = await prepare(deps);
  // `fields=all`: without it the service leaves out all but phone, email and address.
  const res = await call(target, `${PATH}?fields=all`, deps, { method: 'GET' });
  await rejectToken(res, deps);
  if (!res.ok) throw new SendAppointmentsError(`Could not read the patient changes (HTTP ${res.status}).`);
  const body = (await res.json()) as { updates?: (PatientUpdate & { status?: string })[] };
  return (body.updates ?? []).filter((u) => u.status === 'pending');
}

/** Says how one change ended. A 409 means it is no longer waiting (replaced meanwhile): nothing to do. */
export async function reportPatientUpdate(id: string, status: 'done' | 'needs_you', note: string | undefined, deps: SendDeps): Promise<void> {
  const target = await prepare(deps);
  const res = await call(target, `${PATH}/${encodeURIComponent(id)}/result`, deps, { method: 'POST', body: { status, ...(note ? { note } : {}) } });
  await rejectToken(res, deps);
  if (!res.ok && res.status !== 409) throw new SendAppointmentsError(`The service did not accept the patient change (HTTP ${res.status}).`);
}
