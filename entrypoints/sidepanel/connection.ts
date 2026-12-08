import { useCallback, useEffect, useState } from 'react';
import { WEBAPP_TABS_KEY } from '@/src/login/connectWebapp';
import { TOKEN_KEY } from '@/src/api/sendAppointments';
import type { CheckCalendarResponse } from '@/src/messages';
import type { Settings } from '@/src/settings/settings';

export const EYEFINITY_URL = 'https://pm.eyefinity.com/';

/** closed: no Eyefinity tab. open: a tab, but not on the calendar. calendar: the appointment calendar is loaded. */
export type EyefinityState = 'closed' | 'open' | 'calendar';

export interface Connection {
  /** False until the first check has finished, so nothing flashes as missing while it is read. */
  ready: boolean;
  server: boolean;
  signedIn: boolean;
  /** A web-app tab is open, so Connect can reload it. */
  webappTab: boolean;
  eyefinity: EyefinityState;
  /** The Eyefinity tab to bring forward, when there is one. */
  eyefinityTabId: number | null;
  refresh(): void;
}

async function readEyefinity(): Promise<{ state: EyefinityState; tabId: number | null }> {
  const tabs = await browser.tabs.query({ url: 'https://pm.eyefinity.com/*' });
  if (!tabs.length) return { state: 'closed', tabId: null };
  for (const t of tabs) {
    if (!t.id) continue;
    try {
      const check = (await browser.tabs.sendMessage(t.id, { type: 'CHECK_CALENDAR' })) as CheckCalendarResponse | undefined;
      // The page check reports "calendar is not loaded" as its only problem when the tab is elsewhere in Eyefinity.
      if (check?.ok && !check.problems.some((p) => /calendar is not loaded/i.test(p))) return { state: 'calendar', tabId: t.id };
    } catch {
      // A tab opened before the extension was (re)loaded does not answer until it is reloaded.
    }
  }
  return { state: 'open', tabId: tabs[0]?.id ?? null };
}

/** What the Eyefinity tasks tab needs: a server, a sign-in, and the Eyefinity calendar open. Read-only; refreshed every 10 s. */
export function useConnection(settings: Settings): Connection {
  const [signedIn, setSignedIn] = useState(false);
  const [webappTab, setWebappTab] = useState(false);
  const [ready, setReady] = useState(false);
  const [eyefinity, setEyefinity] = useState<{ state: EyefinityState; tabId: number | null }>({ state: 'closed', tabId: null });

  const refresh = useCallback(() => {
    void Promise.all([
      browser.storage.session.get(TOKEN_KEY).then((s) => setSignedIn(Boolean(s[TOKEN_KEY])), () => undefined),
      browser.storage.session.get(WEBAPP_TABS_KEY).then((s) => setWebappTab(((s[WEBAPP_TABS_KEY] as number[] | undefined) ?? []).length > 0), () => undefined),
      readEyefinity().then(setEyefinity, () => undefined),
    ]).then(() => setReady(true));
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 10_000);
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'session' && (TOKEN_KEY in changes || WEBAPP_TABS_KEY in changes)) refresh();
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      clearInterval(timer);
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, [refresh]);

  return { ready, server: Boolean(settings.appointmentsUrl), signedIn, webappTab, eyefinity: eyefinity.state, eyefinityTabId: eyefinity.tabId, refresh };
}

/** Brings the Eyefinity tab forward, or opens Eyefinity in a new tab. */
export async function showEyefinity(tabId: number | null): Promise<void> {
  if (tabId) await browser.tabs.update(tabId, { active: true });
  else await browser.tabs.create({ url: EYEFINITY_URL });
}

/** Reloads and shows the web app's tab so it links the extension again. */
export async function connectWebapp(): Promise<void> {
  await browser.runtime.sendMessage({ type: 'CONNECT_WEBAPP' }).catch(() => undefined);
}
