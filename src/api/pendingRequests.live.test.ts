import { describe, expect, it } from 'vitest';
import { listPendingRequests, markRequestScheduled } from './pendingRequests';
import type { SendDeps } from './sendAppointments';
import { toFormValues } from '../appointments/pendingRequests';
import { DEFAULT_SETTINGS } from '../settings/settings';

// Runs the extension's real client code against a running dr-app-api, so the contract is checked end to end:
//   CHARTFILL_LIVE_API=http://localhost:5296 CHARTFILL_LIVE_CODE=<FrontDesk code> npm test
// Point it at a scratch database: it creates, approves and schedules a request. Skipped when not set.
const base = process.env.CHARTFILL_LIVE_API;
const code = process.env.CHARTFILL_LIVE_CODE ?? '';

/** Test setup only: the extension itself no longer signs in (the web app links it); this gets a token the same way the web app's session does. */
async function signIn(role: string, secret: string, d: SendDeps): Promise<void> {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role, code: secret }) });
  await d.setToken(((await res.json()) as { token: string }).token);
}

function deps(): SendDeps & { store: { token: string | null } } {
  const store = { token: null as string | null };
  return {
    loadSettings: async () => ({ ...DEFAULT_SETTINGS, appointmentsUrl: base ?? '' }),
    hasPermission: async () => true,
    fetch: (input, init) => fetch(input, init),
    getToken: async () => store.token,
    setToken: async (t) => {
      store.token = t;
    },
    store,
  };
}

/** What the web app and the patient do before the extension sees a request. */
async function approvedRequest(token: string): Promise<string> {
  const staff = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const day = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  const created = await fetch(`${base}/api/appointment-requests`, {
    method: 'POST',
    headers: staff,
    body: JSON.stringify({
      patient: { firstName: 'Live', lastName: 'Test', email: 'live@example.com', phone: '5550001111' },
      appointment: { type: 'Comprehensive Eye Exam', provider: 'Dr. Priya Bhuta', date: day, startTime: '09:00', endTime: '09:30' },
    }),
  }).then((r) => r.json() as Promise<{ id: string; token: string }>);

  const intake = {
    dateOfBirth: '1990-01-05', sex: 'female',
    address: { line1: '1 Main St', city: 'Naples', state: 'FL', zip: '34102' },
    emergencyContact: { name: 'Bo Lee', phone: '5553334444' },
    medicalInsurance: { company: '', memberId: '' }, visionInsurance: { company: 'VSP', memberId: 'X1' },
    reasonForVisit: 'Annual exam', currentCorrection: 'glasses', conditions: ['diabetes'],
    medications: '', allergies: '', consent: true,
  };
  const put = await fetch(`${base}/api/intake/${created.token}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(intake) });
  expect(put.status).toBe(204);
  const approve = await fetch(`${base}/api/appointment-requests/${created.id}/approve`, { method: 'POST', headers: staff });
  expect(approve.status).toBe(200);
  return created.id;
}

describe.skipIf(!base)('extension against a live dr-app-api', () => {
  it('signs in, lists an approved request, fills values from it, and reports it scheduled', async () => {
    const d = deps();
    await signIn('FrontDesk', code, d);
    expect(d.store.token).toBeTruthy();

    const id = await approvedRequest(d.store.token!);

    const pending = await listPendingRequests(d);
    const mine = pending.find((r) => r.id === id);
    expect(mine).toBeDefined();
    // The real payload feeds the same mapping the side panel uses.
    expect(toFormValues(mine!)).toMatchObject({
      'patient.firstName': 'Live',
      'patient.lastName': 'Test',
      'patient.dateOfBirth': '01/05/1990',
      'appointment.startTime': '9:00 AM',
      'appointment.duration': '30 min.',
      'appointment.note': 'Reason: Annual exam\nVision: VSP X1',
    });

    await markRequestScheduled(id, 'EHR-LIVE-1', mine!.appointment, d);
    await markRequestScheduled(id, 'EHR-LIVE-1', mine!.appointment, d); // a lost reply can be retried
    expect((await listPendingRequests(d)).some((r) => r.id === id)).toBe(false);
    await expect(markRequestScheduled(id, 'EHR-OTHER', mine!.appointment, d)).rejects.toThrow('not approved');
  });

  it('reports a request the service does not have', async () => {
    const d = deps();
    await signIn('FrontDesk', code, d);
    await expect(markRequestScheduled('00000000-0000-0000-0000-000000000000', 'E', { type: 'x', provider: 'x', date: '2026-01-01', startTime: '09:00', endTime: '09:30' }, d)).rejects.toThrow('no longer has');
  });
});
