// The web app hands the extension a session when staff sign in (see docs/api-contract.md, "Web app link").
// Decisions only; background.ts wires the real browser calls in. The token is never logged.
import type { LinkSessionResponse, LinkStatusResponse, UnlinkSessionResponse } from '../messages';
import type { ConnectionState } from './keepConnected';

export interface LinkDeps {
  setToken(token: string | null): Promise<void>;
  getToken(): Promise<string | null>;
  readConnection(): Promise<ConnectionState>;
  writeConnection(state: ConnectionState): Promise<void>;
  armLogin(): Promise<void>;
  /** Fire and forget: open/sign in Eyefinity. */
  heal(): void;
  /** Fire and forget: queue a calendar sync. */
  enqueueSync(): void;
  /** POST /api/auth/logout with the current token. */
  signOut(): Promise<void>;
  /** Clears Eyefinity's cookies and reloads its open tabs, so nothing from the previous person's session stays on screen. */
  signOutEyefinity(): Promise<void>;
  /** Clears Eyefinity's cookies and closes its windows. */
  closeEyefinity(): Promise<void>;
}

const REFUSED = { ok: false, error: 'Not allowed from this page.' } as const;

/** `fromWebapp`: the sender is a content script (it has a tab) on an allowed web-app origin. */
export async function linkSession(token: string, fromWebapp: boolean, deps: LinkDeps): Promise<LinkSessionResponse> {
  if (!fromWebapp) return REFUSED;
  // A link being replaced belongs to the previous person: end that session on the service too.
  if (await deps.getToken()) {
    try {
      await deps.signOut();
    } catch {
      // best effort: the session also ends on its own
    }
  }
  // Whoever was signed in to Eyefinity before is signed out first, so the new person never inherits that session.
  try {
    await deps.signOutEyefinity();
  } catch {
    await deps.setToken(null); // never leave the previous person's link in place
    await deps.writeConnection({ connected: false, signInTries: 0 });
    return { ok: false, error: 'Could not sign out of Eyefinity.' };
  }
  await deps.setToken(token);
  // Keep the count: a relink must not give a wrong Eyefinity password two more sign-in tries each time.
  await deps.writeConnection({ connected: true, signInTries: (await deps.readConnection()).signInTries });
  await deps.armLogin();
  deps.heal();
  deps.enqueueSync();
  return { ok: true };
}

export async function linkStatus(fromWebapp: boolean, deps: LinkDeps): Promise<LinkStatusResponse> {
  if (!fromWebapp) return REFUSED;
  return { ok: true, linked: Boolean(await deps.getToken()) };
}

export async function unlinkSession(fromWebapp: boolean, deps: LinkDeps): Promise<UnlinkSessionResponse> {
  if (!fromWebapp) return REFUSED;
  // First, or closing the window would make keepConnected open it again.
  await deps.writeConnection({ connected: false, signInTries: 0 });
  try {
    await deps.closeEyefinity();
  } catch {
    // best effort: the Eyefinity session also times out on its own
  }
  try {
    await deps.signOut();
  } catch {
    // best effort: the session also ends on its own
  }
  await deps.setToken(null);
  return { ok: true };
}
