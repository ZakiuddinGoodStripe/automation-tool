import { describe, expect, it, vi } from 'vitest';
import { listPendingRequests, markRequestCancelled, markRequestScheduled, markVisitNote } from './pendingRequests';
import { DEFAULT_SETTINGS } from '../settings/settings';
import type { SendDeps } from './sendAppointments';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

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

describe('listPendingRequests', () => {
  it('reads approved requests with the bearer token', async () => {
    const f = vi.fn(async () => json({ requests: [{ id: 'r1' }] }));
    const list = await listPendingRequests(deps(f));
    expect(list).toEqual([{ id: 'r1' }]);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/appointment-requests?status=approved,move_in_ehr,cancel_in_ehr,confirm_in_ehr,note_in_ehr');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('forgets the token on 401', async () => {
    const d = deps(async () => json({}, 401));
    await expect(listPendingRequests(d)).rejects.toThrow('not connected');
    expect(d.store.token).toBeNull();
  });

  it('needs a sign-in', async () => {
    await expect(listPendingRequests(deps(async () => json({}), null))).rejects.toThrow('not connected');
  });
});

describe('markRequestScheduled', () => {
  const slot = { type: 'Exam', provider: 'Dr. P', date: '2026-12-05', startTime: '10:00', endTime: '10:30' };

  it('posts the EHR id and the slot to the request', async () => {
    const f = vi.fn(async () => json({}));
    await markRequestScheduled('a b', 'E9', slot, deps(f));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/appointment-requests/a%20b/scheduled');
    expect(JSON.parse(String(init.body))).toEqual({ externalAppointmentId: 'E9', slot });
  });

  it('explains 404 and 409', async () => {
    await expect(markRequestScheduled('x', 'E', slot, deps(async () => json({}, 404)))).rejects.toThrow('no longer has');
    await expect(markRequestScheduled('x', 'E', slot, deps(async () => json({}, 409)))).rejects.toThrow('changed');
  });
});

describe('markRequestCancelled', () => {
  it('posts to the request and explains 409', async () => {
    const f = vi.fn(async () => json({}));
    await markRequestCancelled('r1', deps(f));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/appointment-requests/r1/cancelled');
    expect(init.method).toBe('POST');
    await expect(markRequestCancelled('x', deps(async () => json({}, 409)))).rejects.toThrow('no longer waiting');
  });
});

describe('markVisitNote', () => {
  it('posts the exact text written, blank included', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    await markVisitNote('r1', '', deps(f));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/appointment-requests/r1/ehr-visit-note');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ note: '' });
  });
});
