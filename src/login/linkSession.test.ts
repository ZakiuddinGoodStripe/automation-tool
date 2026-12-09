import { describe, expect, it, vi } from 'vitest';
import { linkSession, linkStatus, unlinkSession, type LinkDeps } from './linkSession';
import { isLinkSessionRequest } from '../messages';
import { EMPTY_CONNECTION, type ConnectionState } from './keepConnected';

function make(token: string | null = null, signOut: () => Promise<void> = async () => undefined) {
  const store = { token, connection: null as unknown };
  const calls: string[] = [];
  const deps: LinkDeps = {
    setToken: async (t) => void (store.token = t),
    getToken: async () => store.token,
    readConnection: async () => (store.connection as ConnectionState | null) ?? EMPTY_CONNECTION,
    writeConnection: async (s) => void (store.connection = s),
    armLogin: vi.fn(async () => void calls.push('arm')),
    heal: vi.fn(() => void calls.push('heal')),
    enqueueSync: vi.fn(() => void calls.push('sync')),
    signOut: vi.fn(async () => {
      calls.push('signOut');
      await signOut();
    }),
  };
  return { deps, store, calls };
}

describe('linkSession', () => {
  it('stores the token, marks connected, arms the login, starts heal and a sync', async () => {
    const { deps, store, calls } = make();
    expect(await linkSession('tok', true, deps)).toEqual({ ok: true });
    expect(store.token).toBe('tok');
    expect(store.connection).toEqual({ connected: true, signInTries: 0 });
    expect(calls).toEqual(['arm', 'heal', 'sync']);
  });

  it('linking again keeps the sign-in tries', async () => {
    const { deps, store } = make();
    store.connection = { connected: true, signInTries: 2 };
    await linkSession('tok', true, deps);
    expect(store.connection).toEqual({ connected: true, signInTries: 2 });
  });

  it('refuses from a disallowed origin or a sender without a tab, storing nothing', async () => {
    const { deps, store } = make();
    expect((await linkSession('tok', false, deps)).ok).toBe(false);
    expect(store.token).toBeNull();
    expect(store.connection).toBeNull();
    expect(deps.heal).not.toHaveBeenCalled();
    expect(deps.enqueueSync).not.toHaveBeenCalled();
  });

  it('only accepts a non-empty token of at most 200 characters', () => {
    expect(isLinkSessionRequest({ type: 'LINK_SESSION', token: 'a'.repeat(200) })).toBe(true);
    expect(isLinkSessionRequest({ type: 'LINK_SESSION', token: 'a'.repeat(201) })).toBe(false);
    expect(isLinkSessionRequest({ type: 'LINK_SESSION', token: '' })).toBe(false);
    expect(isLinkSessionRequest({ type: 'LINK_SESSION', token: 5 })).toBe(false);
  });
});

describe('linkStatus', () => {
  it('reports whether a token is held', async () => {
    expect(await linkStatus(true, make('t').deps)).toEqual({ ok: true, linked: true });
    expect(await linkStatus(true, make(null).deps)).toEqual({ ok: true, linked: false });
  });
  it('is refused from a disallowed sender', async () => {
    expect((await linkStatus(false, make('t').deps)).ok).toBe(false);
  });
});

describe('unlinkSession', () => {
  it('logs out, clears the token and stops healing', async () => {
    const { deps, store, calls } = make('tok');
    expect(await unlinkSession(true, deps)).toEqual({ ok: true });
    expect(calls).toEqual(['signOut']);
    expect(store.token).toBeNull();
    expect(store.connection).toEqual({ connected: false, signInTries: 0 });
  });

  it('still clears everything when logout fails', async () => {
    const { deps, store } = make('tok', async () => {
      throw new Error('offline');
    });
    expect(await unlinkSession(true, deps)).toEqual({ ok: true });
    expect(store.token).toBeNull();
    expect(store.connection).toEqual({ connected: false, signInTries: 0 });
  });

  it('is refused from a disallowed sender and keeps the token', async () => {
    const { deps, store } = make('tok');
    expect((await unlinkSession(false, deps)).ok).toBe(false);
    expect(store.token).toBe('tok');
    expect(deps.signOut).not.toHaveBeenCalled();
  });
});
