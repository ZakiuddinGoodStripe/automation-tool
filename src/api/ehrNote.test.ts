import { describe, expect, it, vi } from 'vitest';
import { sendEhrNote } from './ehrNote';
import { DEFAULT_SETTINGS } from '../settings/settings';
import type { SendDeps } from './sendAppointments';

function deps(f: (u: string, init?: RequestInit) => Promise<Response>): SendDeps {
  return {
    loadSettings: async () => ({ ...DEFAULT_SETTINGS, appointmentsUrl: 'https://svc.example' }),
    hasPermission: async () => true,
    fetch: f as unknown as typeof fetch,
    getToken: async () => 'tok',
    setToken: async () => undefined,
  };
}
const ok = () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('sendEhrNote', () => {
  it('posts kind and text to the ehr-note URL with the bearer token', async () => {
    const f = vi.fn(async () => ok());
    await sendEhrNote('a b', { kind: 'error', text: 'Stopped.' }, deps(f));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://svc.example/api/appointment-requests/a%20b/ehr-note');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ kind: 'error', text: 'Stopped.' });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('cuts the text to 500 characters', async () => {
    const f = vi.fn(async () => ok());
    await sendEhrNote('x', { kind: 'info', text: 'a'.repeat(900) }, deps(f));
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body)).text).toHaveLength(500);
  });

  it('sends a clear as null kind and text', async () => {
    const f = vi.fn(async () => ok());
    await sendEhrNote('x', null, deps(f));
    expect(JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ kind: null, text: null });
  });

  it('rejects on a non-2xx so the caller can log it', async () => {
    await expect(sendEhrNote('x', null, deps(async () => new Response('', { status: 500 })))).rejects.toThrow('HTTP 500');
  });
});
