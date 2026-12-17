import { describe, expect, it, vi } from 'vitest';
import { fetchExamForm, listExamWriteback, markExamSaved } from './examWriteback';
import { DEFAULT_SETTINGS } from '../settings/settings';
import type { SendDeps } from './sendAppointments';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function deps(fetchImpl: (u: string, init?: RequestInit) => Promise<Response>, token: string | null = 'tok'): SendDeps & { store: { token: string | null } } {
  const store = { token };
  return {
    loadSettings: async () => ({ ...DEFAULT_SETTINGS, appointmentsUrl: 'https://svc.example' }),
    hasPermission: async () => true,
    fetch: fetchImpl as unknown as typeof fetch,
    getToken: async () => store.token,
    setToken: async (t) => {
      store.token = t;
    },
    store,
  };
}

describe('listExamWriteback', () => {
  it('reads the list with the bearer token', async () => {
    const f = vi.fn(async () => json([{ visitId: 'v1' }]));
    expect(await listExamWriteback(deps(f))).toEqual([{ visitId: 'v1' }]);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/patient-check-in/exam-writeback');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });
  it('forgets the token on 401 and refuses a bad answer', async () => {
    const d = deps(async () => json({}, 401));
    await expect(listExamWriteback(d)).rejects.toThrow('not connected');
    expect(d.store.token).toBeNull();
    await expect(listExamWriteback(deps(async () => json({}, 500)))).rejects.toThrow('HTTP 500');
  });
});

describe('fetchExamForm', () => {
  it('reads the form values and problems', async () => {
    const f = vi.fn(async () => json({ visitId: 'a b', externalPatientId: '37', values: { provider: 'Bhuta, Priya', 'diagnosis.A': 'H52.13' }, problems: ['x'] }));
    const form = await fetchExamForm('a b', deps(f));
    expect(form).toEqual({ visitId: 'a b', externalPatientId: '37', values: { provider: 'Bhuta, Priya', 'diagnosis.A': 'H52.13' }, problems: ['x'] });
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe('https://svc.example/api/patient-check-in/a%20b/exam-form');
  });
  it('refuses a form without a patient id, and explains 404', async () => {
    await expect(fetchExamForm('v', deps(async () => json({ values: {} })))).rejects.toThrow('unexpected');
    await expect(fetchExamForm('v', deps(async () => json({}, 404)))).rejects.toThrow('no finished exam');
  });
});

describe('markExamSaved', () => {
  it('posts to exam-saved', async () => {
    const f = vi.fn(async () => json({}));
    await markExamSaved('v1', deps(f));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/patient-check-in/v1/exam-saved');
    expect(init.method).toBe('POST');
  });
  it('explains 404 and other failures', async () => {
    await expect(markExamSaved('v', deps(async () => json({}, 404)))).rejects.toThrow('no longer has');
    await expect(markExamSaved('v', deps(async () => json({}, 500)))).rejects.toThrow('HTTP 500');
  });
});
