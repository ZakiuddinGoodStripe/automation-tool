import { call, ClaimRefusedError, prepare, rejectToken, SendAppointmentsError, type SendDeps } from './sendAppointments';

const claimPath = (id: string) => `/api/appointment-requests/${encodeURIComponent(id)}/claim`;
const CLIENT_ID_KEY = 'chartfill.clientId';

/** This browser's id, made once and kept, so the service can tell which computer is booking a request. */
export async function clientId(): Promise<string> {
  const stored = (await browser.storage.local.get(CLIENT_ID_KEY))[CLIENT_ID_KEY] as string | undefined;
  if (stored) return stored;
  const id = crypto.randomUUID();
  await browser.storage.local.set({ [CLIENT_ID_KEY]: id });
  return id;
}

/** Asks the service to let this computer book the approved request (a 10-minute lease, renewed per call). */
export async function claimRequest(id: string, clientId: string, deps: SendDeps): Promise<void> {
  const target = await prepare(deps);
  const res = await call(target, claimPath(id), deps, { method: 'POST', body: { clientId } });
  await rejectToken(res, deps);
  if (res.status === 404) throw new ClaimRefusedError('The service no longer has this request.');
  if (res.status === 409) {
    throw new ClaimRefusedError('Another computer is booking this one. Leave it to them, or press the button again in 10 minutes if that computer stopped.');
  }
  if (!res.ok) throw new SendAppointmentsError(`Could not check who is booking this one (HTTP ${res.status}). Press the button again.`);
}
