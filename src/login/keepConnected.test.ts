import { describe, expect, it, vi } from 'vitest';
import { isStuck, keepConnected, MAX_SIGN_IN_TRIES, type ConnectionState, type KeepConnectedDeps } from './keepConnected';

const CALENDAR = 'https://pm.eyefinity.com/Appointments/Calendar';
const LOGIN = 'https://pm.eyefinity.com/Login?ReturnUrl=%2FAppointments%2FCalendar';

function make(state: ConnectionState, tab: { id: number; url?: string } | null) {
  let saved = state;
  const deps: KeepConnectedDeps = {
    readState: async () => saved,
    writeState: vi.fn(async (s: ConnectionState) => {
      saved = s;
    }),
    findTab: async () => tab,
    openWindow: vi.fn(async () => undefined),
    armLogin: vi.fn(async () => undefined),
    reload: vi.fn(async () => undefined),
  };
  return { deps, saved: () => saved };
}

describe('keepConnected', () => {
  it('does nothing until the desk has connected once', async () => {
    const { deps } = make({ connected: false, signInTries: 0 }, null);
    expect(await keepConnected(deps)).toBe('idle');
    expect(deps.openWindow).not.toHaveBeenCalled();
  });

  it('reopens Eyefinity when its window was closed', async () => {
    const { deps } = make({ connected: true, signInTries: 0 }, null);
    expect(await keepConnected(deps)).toBe('opened');
    expect(deps.openWindow).toHaveBeenCalledTimes(1);
  });

  it('signs in again when the session ended, counting the try', async () => {
    const { deps, saved } = make({ connected: true, signInTries: 0 }, { id: 4, url: LOGIN });
    expect(await keepConnected(deps)).toBe('signing-in');
    expect(deps.armLogin).toHaveBeenCalledTimes(1);
    expect(deps.reload).toHaveBeenCalledWith(4);
    expect(saved().signInTries).toBe(1);
  });

  it(`stops after ${MAX_SIGN_IN_TRIES} tries in a row so a wrong password never locks the account`, async () => {
    const { deps } = make({ connected: true, signInTries: MAX_SIGN_IN_TRIES }, { id: 4, url: LOGIN });
    expect(await keepConnected(deps)).toBe('stuck');
    expect(deps.armLogin).not.toHaveBeenCalled();
    expect(deps.reload).not.toHaveBeenCalled();
  });

  it('resets the tries once Eyefinity is past its sign-in page', async () => {
    const { deps, saved } = make({ connected: true, signInTries: 1 }, { id: 4, url: CALENDAR });
    expect(await keepConnected(deps)).toBe('ok');
    expect(saved().signInTries).toBe(0);
    expect(deps.reload).not.toHaveBeenCalled();
  });

  it('writes nothing when all is well and there is nothing to reset', async () => {
    const { deps } = make({ connected: true, signInTries: 0 }, { id: 4, url: CALENDAR });
    expect(await keepConnected(deps)).toBe('ok');
    expect(deps.writeState).not.toHaveBeenCalled();
  });
});

describe('isStuck', () => {
  it('is true only on the sign-in page with the tries at the cap', () => {
    const capped = { connected: true, signInTries: MAX_SIGN_IN_TRIES };
    expect(isStuck(capped, LOGIN)).toBe(true);
    expect(isStuck(capped, CALENDAR)).toBe(false);
    expect(isStuck(capped, undefined)).toBe(false);
    expect(isStuck({ connected: true, signInTries: MAX_SIGN_IN_TRIES - 1 }, LOGIN)).toBe(false);
    expect(isStuck({ connected: false, signInTries: MAX_SIGN_IN_TRIES }, LOGIN)).toBe(false);
  });
});
