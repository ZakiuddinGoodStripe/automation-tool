// "Connect": the extension no longer signs in itself. Reloading an open Dr. Priya web app tab makes the web app link the
// extension again when staff are signed in (and shows its sign-in page when they are not). See docs/api-contract.md, "Web app link".
// No tab-URL permission: the web app's page bridge reports its own tab (WEBAPP_TAB) and the background remembers the ids.
import { isAllowedWebappOrigin } from '../webappOrigin';

export const WEBAPP_TABS_KEY = 'chartfill.webappTabs';

/** WEBAPP_TAB is accepted only from a tab's content script on an allowed web-app origin. Returns the tab id to remember, or null. */
export function acceptWebappTab(sender: { tab?: { id?: number }; url?: string }, dev: boolean): number | null {
  const id = sender.tab?.id;
  if (id === undefined || !sender.url) return null;
  try {
    return isAllowedWebappOrigin(new URL(sender.url).origin, dev) ? id : null;
  } catch {
    return null;
  }
}

/** Newest last, no duplicates. */
export const addWebappTab = (ids: number[], id: number): number[] => [...ids.filter((x) => x !== id), id];

export interface ConnectWebappDeps {
  readIds(): Promise<number[]>;
  writeIds(ids: number[]): Promise<unknown>;
  /** Reloads the tab and brings its window and tab forward; throws when the tab is gone. */
  reloadAndFocus(tabId: number): Promise<unknown>;
}

/** Reloads and brings forward the most recent remembered web-app tab, dropping ones that are gone. 'not-found' when none is left. */
export async function connectViaWebapp(deps: ConnectWebappDeps): Promise<'reloaded' | 'not-found'> {
  const ids = await deps.readIds();
  for (let i = ids.length - 1; i >= 0; i--) {
    try {
      await deps.reloadAndFocus(ids[i]!);
      return 'reloaded';
    } catch {
      ids.splice(i, 1);
      await deps.writeIds([...ids]);
    }
  }
  return 'not-found';
}
