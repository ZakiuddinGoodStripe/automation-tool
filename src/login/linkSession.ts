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
}

const REFUSED = { ok: false, error: 'Not allowed from this page.' } as const;

/** `fromWebapp`: the sender is a content script (it has a tab) on an allowed web-app origin. */
export async function linkSession(token: string, fromWebapp: boolean, deps: LinkDeps): Promise<LinkSessionResponse> {
  if (!fromWebapp) return REFUSED;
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
  try {
    await deps.signOut();
  } catch {
    // best effort: the session also ends on its own
  }
  await deps.setToken(null);
  await deps.writeConnection({ connected: false, signInTries: 0 });
  return { ok: true };
}
