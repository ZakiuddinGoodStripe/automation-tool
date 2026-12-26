import { describe, expect, it, vi } from 'vitest';
import { shownProvider } from '../appointments/appointments';
import { pickPaymentMode, sendAppointments, signOut, testAppointmentsConnection, toCheckIn, SendAppointmentsError, type SendDeps } from './sendAppointments';
import { buildExport, type Appointment } from '../appointments/appointments';
import { DEFAULT_SETTINGS, type Settings } from '../settings/settings';

const configured: Settings = { ...DEFAULT_SETTINGS, appointmentsUrl: 'https://svc.example' };

const appt = (over: Partial<Appointment> = {}): Appointment => ({
  appointmentId: '1', patientId: 7, firstName: 'Jane', lastName: 'Doe', age: 40, date: '2026-11-03', startTime: '14:30', endTime: '15:00',
  durationMinutes: 30, appointmentType: 'Comprehensive Exam', visionInsurance: null, medicalInsurance: null, status: ['Confirmed'],
  note: null, telehealth: false, resourceId: '1', ...over,
});
const payload = (list: Appointment[]) => buildExport('2026-11-01', '2026-11-07', list, new Date('2026-11-03T00:00:00Z'), 'exp-1');

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const options = { lstPaymentMode: [{ text: 'Cash', value: 'Cash' }, { text: 'Insurance', value: 'Insurance' }] };
const okFetch = (async (u: string) =>
  u.endsWith('static-options') ? json(options) : json({ received: 1, saved: 1, removed: 0, failed: 0, checkInIds: [5] })) as unknown as typeof fetch;
const syncAnswer = (over: Record<string, unknown> = {}) => ({ received: 0, saved: 0, removed: 0, failed: 0, checkInIds: [], ...over });

/** The token store is in memory; `store.token` shows what the code kept. Signed in by default. */
function deps(over: Partial<SendDeps> & { settings?: Settings; token?: string | null } = {}): SendDeps & { store: { token: string | null } } {
  const store = { token: over.token === undefined ? 'tok-123' : over.token };
  return {
    loadSettings: async () => over.settings ?? configured,
    hasPermission: over.hasPermission ?? (async () => true),
    fetch: over.fetch ?? okFetch,
    timeoutMs: over.timeoutMs,
    client: over.client,
    getToken: async () => store.token,
    setToken: async (t) => {
      store.token = t;
    },
    store,
  };
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(SendAppointmentsError);
    return (e as Error).message;
  }
  throw new Error('expected a failure');
}

describe('what the server is told about the sender and the reading', () => {
  const sentTo = async (over: Partial<SendDeps>, exportedAt: Date) => {
    const fetch = vi.fn(okFetch);
    await sendAppointments(buildExport('2026-11-01', '2026-11-07', [], exportedAt, 'exp-1'), deps({ ...over, fetch }));
    return fetch.mock.calls.at(-1)![1]!;
  };

  it('sends how old the reading is, by this PC\'s own clock', async () => {
    const init = await sentTo({}, new Date(Date.now() - 40_000));
    const { readAgeMs } = JSON.parse(init.body as string) as { readAgeMs: number };
    expect(readAgeMs).toBeGreaterThanOrEqual(40_000);
    expect(readAgeMs).toBeLessThan(50_000);
  });

  it('names itself in X-Client when a name is given, and sends none otherwise', async () => {
    expect((await sentTo({ client: 'chartfill/1.2.3' }, new Date())).headers).toMatchObject({ 'X-Client': 'chartfill/1.2.3' });
    expect((await sentTo({}, new Date())).headers).not.toHaveProperty('X-Client');
  });
});

describe('mapping', () => {
  it('maps an appointment to a new check-in', () => {
    expect(toCheckIn(appt(), 'Cash')).toMatchObject({
      patientCheckInId: 0, checkInDate: '2026-11-03', checkInTime: '14:30', appointmentTime: '14:30',
      firstName: 'Jane', lastName: 'Doe', externalAppointmentId: '1', endTime: '15:00', appointmentType: 'Comprehensive Exam',
      paymentMode: 'Cash',
    });
    expect(toCheckIn(appt(), 'Cash')).not.toHaveProperty('status');
  });
  it('sends the EHR patient and provider column ids only when known', () => {
    expect(toCheckIn(appt({ patientId: 7, resourceId: '12', provider: 'Bhuta, Priya' }), 'Cash')).toMatchObject({
      externalPatientId: '7', ehrResourceId: '12', ehrProvider: 'Bhuta, Priya',
    });
    const none = toCheckIn(appt({ patientId: null, resourceId: null }), 'Cash');
    expect(none.externalPatientId).toBeUndefined();
    expect(none.ehrResourceId).toBeUndefined();
    expect(none.ehrProvider).toBeUndefined();
  });
  it('sends Eyefinity\'s Confirmation Status only when the calendar event carries it', () => {
    expect(toCheckIn(appt({ confirmed: true }), 'Cash').ehrConfirmed).toBe(true);
    expect(toCheckIn(appt({ confirmed: false }), 'Cash').ehrConfirmed).toBe(false);
    expect(toCheckIn(appt(), 'Cash').ehrConfirmed).toBeUndefined();
  });
  it('sends insurance and note only when present', () => {
    const none = toCheckIn(appt({ medicalInsurance: 'No Insurance Selected', visionInsurance: null, note: null }), 'Cash');
    expect(none.visionInsurance).toBeUndefined();
    expect(none.note).toBeUndefined();
    const full = toCheckIn(appt({ visionInsurance: 'VSP', note: 'bring glasses' }), 'Cash');
    expect(full).toMatchObject({ visionInsurance: 'VSP', note: 'bring glasses' });
  });
  it('picks the payment mode from the service list', () => {
    const list = options.lstPaymentMode;
    expect(pickPaymentMode(list, true)).toBe('Insurance');
    expect(pickPaymentMode(list, false)).toBe('Cash');
    expect(pickPaymentMode([{ text: 'Other', value: 'Other' }], true)).toBe('Other');
  });
});

describe('sendAppointments', () => {
  it('posts the whole read in one sync call with the bearer token, no cookies and no redirects', async () => {
    const spy = vi.fn((async (u: string) =>
      u.endsWith('static-options') ? json(options) : json(syncAnswer({ received: 2, saved: 2, removed: 1, checkInIds: [5, 6] }))) as unknown as (u: string, i: RequestInit) => Promise<Response>);
    const out = await sendAppointments(
      payload([appt(), appt({ appointmentId: '2', medicalInsurance: 'Aetna' })]),
      deps({ fetch: spy as unknown as typeof fetch }),
    );
    expect(out).toMatchObject({ received: 2, created: 2, removed: 1, failed: 0, updated: null, checkInIds: [5, 6] });

    const posts = spy.mock.calls.filter(([, i]) => i.method === 'POST');
    expect(posts).toHaveLength(1);
    const [url, init] = posts[0]!;
    expect(url).toBe('https://svc.example/api/patient-check-in/sync');
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok-123' });
    expect(init.headers).not.toHaveProperty('X-Validate-Key');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ from: '2026-11-01', to: '2026-11-07' });
    expect(body.appointments).toHaveLength(2);
    expect(body.appointments[0]).toMatchObject({ externalAppointmentId: '1', paymentMode: 'Cash' });
    expect(body.appointments[1]).toMatchObject({ externalAppointmentId: '2', paymentMode: 'Insurance' });
  });

  it('sends the provider the read was made for, so the service removes only that provider visits', async () => {
    const spy = vi.fn(async (_u: string, _i: RequestInit) => json(syncAnswer()));
    const exp = buildExport('2026-11-01', '2026-11-07', [], new Date('2026-11-03T00:00:00Z'), 'exp-1', shownProvider(['Bhuta, Priya']));
    await sendAppointments(exp, deps({ fetch: spy as unknown as typeof fetch }));
    expect(JSON.parse(String(spy.mock.calls[0]![1].body))).toMatchObject({ provider: 'Bhuta, Priya', appointments: [] });
  });

  it.each([[[]], [['Bhuta, Priya', 'Lee, Ann']]])('omits the provider when %j is shown, so the service removes nothing', async (shown) => {
    const spy = vi.fn(async (_u: string, _i: RequestInit) => json(syncAnswer()));
    const exp = buildExport('2026-11-01', '2026-11-07', [], new Date('2026-11-03T00:00:00Z'), 'exp-1', shownProvider(shown));
    await sendAppointments(exp, deps({ fetch: spy as unknown as typeof fetch }));
    expect(JSON.parse(String(spy.mock.calls[0]![1].body))).not.toHaveProperty('provider');
  });

  it('reports refused appointments from the answer', async () => {
    const f = (async (u: string) =>
      u.endsWith('static-options') ? json(options) : json(syncAnswer({ received: 2, saved: 1, failed: 1, checkInIds: [5] }))) as unknown as typeof fetch;
    expect(await sendAppointments(payload([appt(), appt({ appointmentId: '2' })]), deps({ fetch: f }))).toMatchObject({ received: 2, created: 1, failed: 1 });
  });

  it('fails when every appointment is refused', async () => {
    const f = (async (u: string) =>
      u.endsWith('static-options') ? json(options) : json(syncAnswer({ received: 1, failed: 1 }))) as unknown as typeof fetch;
    expect(await failure(sendAppointments(payload([appt()]), deps({ fetch: f })))).toMatch(/refused all 1/);
  });

  it('still sends an empty read, because it means everything in the range was cancelled', async () => {
    const spy = vi.fn(async (_u: string, _i: RequestInit) => json(syncAnswer({ removed: 3 })));
    const out = await sendAppointments(payload([]), deps({ fetch: spy as unknown as typeof fetch }));
    expect(out).toMatchObject({ received: 0, created: 0, removed: 3, failed: 0 });
    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toBe('https://svc.example/api/patient-check-in/sync');
    expect(JSON.parse(String(init.body))).toEqual({ from: '2026-11-01', to: '2026-11-07', appointments: [], readAgeMs: expect.any(Number) });
  });

  it('refuses before any request when the URL, sign-in or permission is missing', async () => {
    const spy = vi.fn();
    const f = spy as unknown as typeof fetch;
    const p = payload([appt()]);
    expect(await failure(sendAppointments(p, deps({ settings: { ...DEFAULT_SETTINGS, appointmentsUrl: '' }, fetch: f })))).toMatch(/appointments service URL/);
    expect(await failure(sendAppointments(p, deps({ token: null, fetch: f })))).toMatch(/not connected/);
    expect(await failure(sendAppointments(p, deps({ hasPermission: async () => false, fetch: f })))).toMatch(/not allowed to contact svc\.example/);
    expect(await failure(sendAppointments(p, deps({ settings: { ...configured, appointmentsUrl: 'http://svc.example' }, fetch: f })))).toMatch(/https/);
    expect(spy).not.toHaveBeenCalled();
  });

  it('maps errors to messages that carry no data', async () => {
    const withStatus = (status: number) => deps({ fetch: (async () => json({ secret: 'Jane Doe' }, status)) as unknown as typeof fetch });
    const p = payload([appt()]);
    const d401 = withStatus(401);
    expect(await failure(sendAppointments(p, d401))).toMatch(/not connected/);
    expect(d401.store.token).toBeNull();
    const server = await failure(sendAppointments(p, withStatus(503)));
    expect(server).toMatch(/HTTP 503/);
    expect(server).not.toMatch(/Jane/);
  });

  it('reports a timeout and a network failure distinctly', async () => {
    const hang = (async (_u: string, init: RequestInit) =>
      new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))) as unknown as typeof fetch;
    const p = payload([appt()]);
    expect(await failure(sendAppointments(p, deps({ fetch: hang, timeoutMs: 10 })))).toMatch(/did not answer within/);
    const down = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    expect(await failure(sendAppointments(p, deps({ fetch: down })))).toMatch(/Could not reach/);
  });
});

describe('testAppointmentsConnection', () => {
  it('makes a read-only call and sends no body', async () => {
    const spy = vi.fn(async () => json(options));
    await testAppointmentsConnection(deps({ fetch: spy as unknown as typeof fetch }));
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/patient-check-in/static-options');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });
});

describe('patient details in the check-in', () => {
  const patient = { dateOfBirth: '08/08/1973', gender: 'F', phone: '(239) 289-4416', email: 'a@b.co', address: '320 Bergus St', city: 'Naples', state: 'FL', zip: '34117' };
  it('sends the EHR patient record when it was read', () => {
    expect(toCheckIn(appt({ patient }), 'Cash')).toMatchObject(patient);
  });
  it('cuts the phone to the first 25 characters, like the other text fields', () => {
    const phone = '1234567890123456789012345678XY';
    expect(toCheckIn(appt({ patient: { ...patient, phone } }), 'Cash').phone).toBe(phone.slice(0, 25));
  });
  it('omits them when the record could not be read, so the service keeps what it has', () => {
    const c = toCheckIn(appt(), 'Cash');
    for (const k of ['dateOfBirth', 'gender', 'phone', 'email', 'address', 'city', 'state', 'zip'] as const) expect(c[k]).toBeUndefined();
  });
});

describe('signOut', () => {
  it('posts to logout with the bearer token', async () => {
    const spy = vi.fn(async (_u: string, _i: RequestInit) => new Response(null, { status: 204 }));
    await signOut(deps({ fetch: spy as unknown as typeof fetch }));
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toBe('https://svc.example/api/auth/logout');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-123');
  });

  it('calls nothing when there is no token', async () => {
    const spy = vi.fn();
    await signOut(deps({ token: null, fetch: spy as unknown as typeof fetch }));
    expect(spy).not.toHaveBeenCalled();
  });
});
