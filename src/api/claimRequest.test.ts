import { afterEach, describe, expect, it, vi } from 'vitest';
import { claimRequest, clientId } from './claimRequest';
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

afterEach(() => vi.unstubAllGlobals());

describe('claimRequest', () => {
  it('posts the client id to the claim URL with the bearer token', async () => {
    const f = vi.fn(async () => json({}));
    await claimRequest('a b', 'C1', deps(f));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/appointment-requests/a%20b/claim');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ clientId: 'C1' });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('says another computer is booking it on 409', async () => {
    await expect(claimRequest('x', 'C1', deps(async () => json({}, 409)))).rejects.toThrow('Another computer is booking this one.');
  });

  it('says the request is gone on 404', async () => {
    await expect(claimRequest('x', 'C1', deps(async () => json({}, 404)))).rejects.toThrow('The service no longer has this request.');
  });

  it('explains other failures', async () => {
    await expect(claimRequest('x', 'C1', deps(async () => json({}, 500)))).rejects.toThrow('(HTTP 500)');
  });
});

describe('clientId', () => {
  it('creates an id once and returns the same one after', async () => {
    const local: Record<string, unknown> = {};
    vi.stubGlobal('browser', {
      storage: {
        local: {
          get: async (key: string) => (key in local ? { [key]: local[key] } : {}),
          set: async (items: Record<string, unknown>) => {
            Object.assign(local, items);
          },
        },
      },
    });
    const first = await clientId();
    expect(first).toMatch(/[0-9a-f-]{36}/);
    expect(await clientId()).toBe(first);
    expect(local['chartfill.clientId']).toBe(first);
  });
});
