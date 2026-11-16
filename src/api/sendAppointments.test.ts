import { describe, expect, it, vi } from 'vitest';
import { pickPaymentMode, sendAppointments, signIn, testAppointmentsConnection, toCheckIn, SendAppointmentsError, type SendDeps } from './sendAppointments';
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
  u.endsWith('static-options') ? json(options) : json({ objResponse: true, objResponsePatientCheckIn: 5 })) as unknown as typeof fetch;

/** The token store is in memory; `store.token` shows what the code kept. Signed in by default. */
function deps(over: Partial<SendDeps> & { settings?: Settings; token?: string | null } = {}): SendDeps & { store: { token: string | null } } {
  const store = { token: over.token === undefined ? 'tok-123' : over.token };
  return {
    loadSettings: async () => over.settings ?? configured,
    hasPermission: over.hasPermission ?? (async () => true),
    fetch: over.fetch ?? okFetch,
    timeoutMs: over.timeoutMs,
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

describe('mapping', () => {
  it('maps an appointment to a new check-in', () => {
    expect(toCheckIn(appt(), 'Cash')).toMatchObject({
      patientCheckInId: 0, checkInDate: '2026-11-03', checkInTime: '14:30', appointmentTime: '14:30',
      firstName: 'Jane', lastName: 'Doe', externalAppointmentId: '1', endTime: '15:00', appointmentType: 'Comprehensive Exam',
      paymentMode: 'Cash', status: 'Confirmed',
    });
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
  it('posts one check-in per appointment with the bearer token, no cookies and no redirects', async () => {
    const spy = vi.fn(okFetch as unknown as (u: string, i: RequestInit) => Promise<Response>);
    const out = await sendAppointments(
      payload([appt(), appt({ appointmentId: '2', medicalInsurance: 'Aetna' })]),
      deps({ fetch: spy as unknown as typeof fetch }),
    );
    expect(out).toMatchObject({ received: 2, created: 2, failed: 0 });

    const posts = spy.mock.calls.filter(([, i]) => i.method === 'POST');
    expect(posts).toHaveLength(2);
    const [url, init] = posts[0]!;
    expect(url).toBe('https://svc.example/api/patient-check-in/save');
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok-123' });
    expect(init.headers).not.toHaveProperty('X-Validate-Key');
    expect(JSON.parse(String(posts[1]![1].body)).paymentMode).toBe('Insurance');
  });

  it('counts refused appointments and still sends the rest', async () => {
    let n = 0;
    const f = (async (u: string) =>
      u.endsWith('static-options') ? json(options) : n++ === 0 ? json({ title: 'bad' }, 400) : json({ objResponse: true })) as unknown as typeof fetch;
    expect(await sendAppointments(payload([appt(), appt({ appointmentId: '2' })]), deps({ fetch: f }))).toMatchObject({ created: 1, failed: 1 });
  });

  it('fails when every appointment is refused', async () => {
    const f = (async (u: string) => (u.endsWith('static-options') ? json(options) : json({ objResponse: false }))) as unknown as typeof fetch;
    expect(await failure(sendAppointments(payload([appt()]), deps({ fetch: f })))).toMatch(/refused all 1/);
  });

  it('sends nothing for an empty export', async () => {
    const spy = vi.fn();
    expect(await sendAppointments(payload([]), deps({ fetch: spy as unknown as typeof fetch }))).toMatchObject({ received: 0, created: 0 });
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses before any request when the URL, sign-in or permission is missing', async () => {
    const spy = vi.fn();
    const f = spy as unknown as typeof fetch;
    const p = payload([appt()]);
    expect(await failure(sendAppointments(p, deps({ settings: DEFAULT_SETTINGS, fetch: f })))).toMatch(/appointments service URL/);
    expect(await failure(sendAppointments(p, deps({ token: null, fetch: f })))).toMatch(/Sign in to the appointments service/);
    expect(await failure(sendAppointments(p, deps({ hasPermission: async () => false, fetch: f })))).toMatch(/not allowed to contact svc\.example/);
    expect(await failure(sendAppointments(p, deps({ settings: { ...configured, appointmentsUrl: 'http://svc.example' }, fetch: f })))).toMatch(/https/);
    expect(spy).not.toHaveBeenCalled();
  });

  it('maps errors to messages that carry no data', async () => {
    const withStatus = (status: number) => deps({ fetch: (async () => json({ secret: 'Jane Doe' }, status)) as unknown as typeof fetch });
    const p = payload([appt()]);
    const d401 = withStatus(401);
    expect(await failure(sendAppointments(p, d401))).toMatch(/Sign in again/);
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
  it('omits them when the record could not be read, so the service keeps what it has', () => {
    const c = toCheckIn(appt(), 'Cash');
    for (const k of ['dateOfBirth', 'gender', 'phone', 'email', 'address', 'city', 'state', 'zip'] as const) expect(c[k]).toBeUndefined();
  });
});

describe('signIn', () => {
  const login = (status: number, body: unknown = { token: 'new-tok', expiresAt: '2026-11-17T04:12:00Z' }) =>
    vi.fn(async (_u: string, _i: RequestInit) => json(body, status));

  it('posts the FrontDesk role and code without a token, and keeps the returned token', async () => {
    const spy = login(200);
    const d = deps({ token: null, fetch: spy as unknown as typeof fetch });
    await signIn('the-code', d);
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toBe('https://svc.example/api/auth/login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ role: 'FrontDesk', code: 'the-code' });
    expect(init.headers).not.toHaveProperty('Authorization');
    expect(d.store.token).toBe('new-tok');
  });

  it('keeps nothing and says why when the code is wrong or the answer is odd', async () => {
    const wrong = deps({ token: null, fetch: login(401, { statusCode: 401, errorMessage: 'Invalid role or code.' }) as unknown as typeof fetch });
    expect(await failure(signIn('x', wrong))).toMatch(/Wrong code/);
    expect(wrong.store.token).toBeNull();
    expect(await failure(signIn('x', deps({ fetch: login(429, {}) as unknown as typeof fetch })))).toMatch(/Too many/);
    expect(await failure(signIn('x', deps({ token: null, fetch: login(200, {}) as unknown as typeof fetch })))).toMatch(/unexpected/);
  });
});
