import type { EyefinityLogin } from '../login/fillLogin';
import { call, prepare, rejectToken, SendAppointmentsError, type SendDeps } from './sendAppointments';

/** The scheduling-only Eyefinity login, held by the service. Used at once and never stored. */
export async function fetchEyefinityLogin(deps: SendDeps): Promise<EyefinityLogin> {
  const target = await prepare(deps);
  const res = await call(target, '/api/eyefinity-login', deps, { method: 'GET' });
  await rejectToken(res, deps);
  if (res.status === 503) throw new SendAppointmentsError('The Eyefinity login is not set up on the service. Ask the clinic.');
  if (!res.ok) throw new SendAppointmentsError(`Could not get the Eyefinity login (HTTP ${res.status}).`);
  const body = (await res.json().catch(() => null)) as Partial<EyefinityLogin> | null;
  if (!body || typeof body.officeId !== 'string' || typeof body.username !== 'string' || typeof body.password !== 'string') {
    throw new SendAppointmentsError('The service sent an unexpected answer for the Eyefinity login.');
  }
  return { officeId: body.officeId, username: body.username, password: body.password };
}
