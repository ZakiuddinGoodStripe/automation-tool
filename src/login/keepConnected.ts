// Keeps the desk's Eyefinity window open and signed in, so nobody has to notice it closed or timed out.
// Only after the desk pressed Sync Eyefinity once in this browser session (`connected`), and never more than
// MAX_SIGN_IN_TRIES sign-ins in a row: a wrong or changed password stops here for a person instead of locking the account.

export const MAX_SIGN_IN_TRIES = 2;

export interface ConnectionState {
  connected: boolean;
  signInTries: number;
}
export const EMPTY_CONNECTION: ConnectionState = { connected: false, signInTries: 0 };

export interface KeepConnectedDeps {
  readState(): Promise<ConnectionState>;
  writeState(state: ConnectionState): Promise<void>;
  findTab(): Promise<{ id: number; url?: string } | null>;
  /** Opens Eyefinity's calendar in a window of its own, without taking the focus. */
  openWindow(): Promise<void>;
  /** Lets the sign-in page have the login once (see background.ts). */
  armLogin(): Promise<void>;
  reload(tabId: number): Promise<void>;
}

export type KeepConnectedOutcome = 'idle' | 'opened' | 'signing-in' | 'stuck' | 'ok';

export const isSignInPage = (url: string | undefined) => {
  if (!url) return false;
  const at = new URL(url);
  return at.origin === 'https://pm.eyefinity.com' && at.pathname.toLowerCase().startsWith('/login');
};

export async function keepConnected(deps: KeepConnectedDeps): Promise<KeepConnectedOutcome> {
  const state = await deps.readState();
  if (!state.connected) return 'idle';
  const tab = await deps.findTab();
  if (!tab) {
    await deps.openWindow(); // Eyefinity then shows its sign-in page, which the next turn fills
    return 'opened';
  }
  if (isSignInPage(tab.url)) {
    if (state.signInTries >= MAX_SIGN_IN_TRIES) return 'stuck';
    await deps.writeState({ ...state, signInTries: state.signInTries + 1 });
    await deps.armLogin();
    await deps.reload(tab.id); // the sign-in page asks for the login as it loads
    return 'signing-in';
  }
  if (state.signInTries !== 0) await deps.writeState({ ...state, signInTries: 0 });
  return 'ok';
}
