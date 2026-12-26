import { describe, expect, it, vi } from 'vitest';
import { EyefinityLimitError, fetchEyefinityLogin } from './eyefinityLogin';
import { DEFAULT_SETTINGS } from '../settings/settings';
import type { SendDeps } from './sendAppointments';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const deps = (f: () => Promise<Response>): SendDeps => ({
  loadSettings: async () => ({ ...DEFAULT_SETTINGS, appointmentsUrl: 'https://svc.example' }),
  hasPermission: async () => true,
  fetch: f as unknown as typeof fetch,
  getToken: async () => 'tok',
  setToken: async () => undefined,
});

describe('fetchEyefinityLogin', () => {
  it('reads the login with the bearer token', async () => {
    const f = vi.fn(async () => json({ officeId: '1', username: 'u', password: 'p' }));
    expect(await fetchEyefinityLogin(deps(f))).toEqual({ officeId: '1', username: 'u', password: 'p' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/eyefinity-login');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });
  it('says when the service has no login set up', async () => {
    await expect(fetchEyefinityLogin(deps(async () => json({}, 503)))).rejects.toThrow('not set up');
  });
  it("passes on the service's limit message as a refusal, asking once", async () => {
    const f = vi.fn(async () => json({ statusCode: 429, errorMessage: 'Too many Eyefinity sign-ins this hour. Try again later.' }, 429));
    const error = await fetchEyefinityLogin(deps(f)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EyefinityLimitError);
    expect((error as Error).message).toBe('Too many Eyefinity sign-ins this hour. Try again later.');
    expect(f).toHaveBeenCalledTimes(1);
  });
  it('rejects an answer missing a field', async () => {
    await expect(fetchEyefinityLogin(deps(async () => json({ officeId: '1' })))).rejects.toThrow('unexpected');
  });
});
