import { version } from '../package.json';
import { sendAppointments, signOut, testAppointmentsConnection, TOKEN_KEY, type FetchDeps, type SendDeps } from '../src/api/sendAppointments';
import { listPendingRequests, markEhrConfirmation, markRequestCancelled, markRequestScheduled } from '../src/api/pendingRequests';
import { listPatientUpdates, reportPatientUpdate } from '../src/api/patientUpdates';
import { runPatientUpdates, type ChartTabDeps } from '../src/patientUpdate/runPatientUpdates';
import { createPatientReader } from '../src/patientUpdate/readPatient';
import { fetchExamForm, listExamWriteback, markExamSaved, undoExamSaved } from '../src/api/examWriteback';
import { fillExam } from '../src/ehrRunner/examWriteback';
import { forgetExamTab, readExamTabs, setExamTab } from '../src/ehrRunner/examTabs';
import { patchExamFill, readExamClicks, readExamFills, setExamClick, setExamFill } from '../src/ehrRunner/examFills';
import { isSaveDone } from '../src/ehrRunner/examSaveDetect';
import { EyefinityLimitError, fetchEyefinityLogin } from '../src/api/eyefinityLogin';
import { loadSettings } from '../src/settings/settingsStore';
import { chartTabs, createRunner, findEyefinityTab, isEyefinityTab } from '../src/ehrRunner/runner';
import { runCalendarSync } from '../src/ehrRunner/calendarSync';
import { readRunState, RUN_LOG_KEY, SYNC_JOB } from '../src/ehrRunner/runState';
import { EMPTY_CONNECTION, isStuck, keepConnected, refuseSignIn, stuckText, type ConnectionState } from '../src/login/keepConnected';
import { reviveEyefinityTab } from '../src/login/clickToConnect';
import { closeEyefinityWindows } from '../src/login/closeEyefinity';
import { reopenTab } from '../src/login/reopenTab';
import { CALENDAR_AFTER_SIGN_IN_MS, calendarAfterSignIn } from '../src/login/calendarAfterSignIn';
import { isAllowedWebappOrigin } from '../src/webappOrigin';
import { acceptWebappTab, addWebappTab, connectViaWebapp, WEBAPP_TABS_KEY, type ConnectWebappDeps } from '../src/login/connectWebapp';
import { linkSession, linkStatus, unlinkSession, type LinkDeps } from '../src/login/linkSession';
import type { FetchAppointmentsResponse } from '../src/messages';
import {
  isMarkRequestCancelledRequest,
  isReadEhrDayRequest,
  isReadPatientRequest,
  type ReadPatientResponse,
  type MarkRequestCancelledResponse,
  type ReadDayResponse,
  type ReadEhrDayResponse,
  isFetchPendingRequestsRequest,
  isFetchExamWritebackRequest,
  isFillExamRequest,
  isMarkExamSavedRequest,
  isExamSaveClickedMessage,
  isExamFillStatusRequest,
  isUndoExamSavedRequest,
  type ExamFillStatusResponse,
  type UndoExamSavedResponse,
  type FetchExamWritebackResponse,
  type MarkExamSavedResponse,
  isMarkRequestScheduledRequest,
  isEhrStatusRequest,
  isSearchEhrPatientsRequest,
  isSendAppointmentsRequest,
  isBookInEhrRequest,
  isSyncCalendarNowRequest,
  type SyncCalendarNowResponse,
  isLinkSessionRequest,
  isWebappTabRequest,
  isConnectWebappRequest,
  type ConnectWebappResponse,
  isLinkStatusRequest,
  isUnlinkSessionRequest,
  isWakeAfterRequest,
  type LinkSessionResponse,
  type LinkStatusResponse,
  type UnlinkSessionResponse,
  isRunEhrTaskRequest,
  isStopEhrTaskRequest,
  isEhrTaskStatusRequest,
  isOpenEyefinityRequest,
  isEyefinityLoginRequest,
  type EyefinityLoginResponse,
  type OpenEyefinityResponse,
  type EhrTaskStatusResponse,
  isMarkEhrConfirmationRequest,
  type BookInEhrResponse,
  type MarkEhrConfirmationResponse,
  isTestAppointmentsConnectionRequest,
  type FetchPendingRequestsResponse,
  type MarkRequestScheduledResponse,
  type EhrStatusResponse,
  type SearchEhrPatientsResponse,
  type SendAppointmentsResponse,
} from '../src/messages';

// Eyefinity's appointment calendar; signed out, Eyefinity shows its sign-in first.
const EYEFINITY_CALENDAR_URL = 'https://pm.eyefinity.com/Appointments/Calendar';

// The sign-in page gets the login only for this long after Sync Eyefinity, and once: a stray or repeated visit to the page
// (or a wrong password) never retries or loops.
const LOGIN_ARMED_KEY = 'chartfill.loginArmedUntil';
const LOGIN_WINDOW_MS = 2 * 60_000;
const armLogin = () => browser.storage.session.set({ [LOGIN_ARMED_KEY]: Date.now() + LOGIN_WINDOW_MS });

// Set as the login is handed to the sign-in page: the first Eyefinity page after it goes to the calendar (calendarAfterSignIn.ts).
const CALENDAR_AFTER_SIGN_IN_KEY = 'chartfill.calendarAfterSignInUntil';

const openEyefinityWindow = (focused: boolean) =>
  browser.windows.create({ url: EYEFINITY_CALENDAR_URL, type: 'popup', width: 1280, height: 860, focused });

// Self-healing connection (keepConnected.ts): set by Sync Eyefinity, gone when the browser closes.
const CONNECTION_KEY = 'chartfill.eyefinityConnection';
const HEAL_ALARM = 'eyefinity-heal';
const readConnection = async (): Promise<ConnectionState> => ({
  ...EMPTY_CONNECTION,
  ...((await browser.storage.session.get(CONNECTION_KEY))[CONNECTION_KEY] as ConnectionState | undefined),
});
let healing: Promise<unknown> | null = null;
function heal() {
  healing ??= keepConnected({
    readState: readConnection,
    writeState: (state) => browser.storage.session.set({ [CONNECTION_KEY]: state }),
    findTab: async () => {
      const found = await findEyefinityTab(); // the calendar tab, never an exam tab
      const tab = found ? await browser.tabs.get(found.id).catch(() => null) : null;
      return tab?.id ? { id: tab.id, url: tab.url || tab.pendingUrl } : null;
    },
    openWindow: async () => void (await openEyefinityWindow(false)),
    armLogin,
    reload: (tabId) => reopenTab(browser.tabs, tabId, EYEFINITY_CALENDAR_URL),
  })
    .catch(() => undefined) // the next turn tries again
    .finally(() => (healing = null));
  return healing;
}

const deps: FetchDeps = {
  loadSettings,
  hasPermission: (originPattern) => browser.permissions.contains({ origins: [originPattern] }),
  fetch: (input, init) => fetch(input, init),
  client: `chartfill/${version}`,
};

const sendDeps: SendDeps = {
  ...deps,
  getToken: async () => {
    const stored = await browser.storage.session.get(TOKEN_KEY);
    return typeof stored[TOKEN_KEY] === 'string' ? stored[TOKEN_KEY] : null;
  },
  setToken: (token) => (token ? browser.storage.session.set({ [TOKEN_KEY]: token }) : browser.storage.session.remove(TOKEN_KEY)),
};

// Does each request's Eyefinity task, one at a time, with or without the side panel.
const SYNC_ALARM = 'calendar-sync';
const SYNC_WIDE_ALARM = 'calendar-sync-wide';
const SYNC_ON_LOAD_QUIET_MS = 2 * 60_000; // no extra sync when the last one worked this recently
const SYNC_WAIT_MAX_MS = 90_000;
// A patient's chart in a window of its own, unfocused; never taken for the calendar tab (`chartTabs`).
const chartDeps: ChartTabDeps = {
  openTab: async (url) => {
    const tabId = (await browser.windows.create({ url, type: 'popup', width: 1280, height: 860, focused: false }))!.tabs![0]!.id!;
    chartTabs.add(tabId);
    return tabId;
  },
  closeTab: async (tabId) => {
    await browser.tabs.remove(tabId);
    chartTabs.delete(tabId);
  },
  tabUrl: async (tabId) => (await browser.tabs.get(tabId).catch(() => null))?.url,
  readChart: (tabId) => browser.tabs.sendMessage(tabId, { type: 'READ_CHART' }),
  sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};
const readPatient = createPatientReader(chartDeps);
const writePatients = () =>
  runPatientUpdates({
    ...chartDeps,
    list: () => listPatientUpdates(sendDeps),
    report: (id, status, note) => reportPatientUpdate(id, status, note, sendDeps),
    reloadTab: (tabId) => browser.tabs.reload(tabId),
    save: (tabId, values) => browser.tabs.sendMessage(tabId, { type: 'SAVE_CHART', values }),
  });

/** Queues the writing only when something waits and Eyefinity is open and signed in. */
async function patientUpdatesDue() {
  if (!(await sendDeps.getToken())) return;
  const tab = await findEyefinityTab();
  const url = tab ? (await browser.tabs.get(tab.id)).url : undefined;
  if (!url || new URL(url).pathname.toLowerCase().startsWith('/login')) return;
  if ((await listPatientUpdates(sendDeps)).length) await runner.enqueuePatientUpdates();
}

const runner = createRunner(sendDeps, (watching, daysAhead) =>
  runCalendarSync(
    {
      loadSettings,
      isSignedIn: async () => Boolean(await sendDeps.getToken()),
      findEyefinityTab,
      readAppointments: async (tabId, from, to) =>
        (await browser.tabs.sendMessage(tabId, { type: 'FETCH_APPOINTMENTS', from, to })) as FetchAppointmentsResponse | undefined,
      send: (payload) => sendAppointments(payload, sendDeps),
      now: () => new Date(),
      waitTabLoaded: async (tabId) => {
        const end = Date.now() + 20_000;
        while (Date.now() < end && (await browser.tabs.get(tabId).catch(() => null))?.status !== 'complete') await new Promise((r) => setTimeout(r, 500));
        await new Promise((r) => setTimeout(r, 1500)); // the page's own scripts start just after it loads
      },
    },
    watching,
    daysAhead,
  ),
  writePatients,
);

// Tab ids of open web-app pages, reported by their page bridge (WEBAPP_TAB); Connect reloads one of them.
const readWebappTabs = async () => ((await browser.storage.session.get(WEBAPP_TABS_KEY))[WEBAPP_TABS_KEY] as number[] | undefined) ?? [];
const connectDeps: ConnectWebappDeps = {
  readIds: readWebappTabs,
  writeIds: (ids) => browser.storage.session.set({ [WEBAPP_TABS_KEY]: ids }),
  reloadAndFocus: async (tabId) => {
    const { windowId } = await browser.tabs.get(tabId); // throws when the tab is gone
    await browser.tabs.reload(tabId);
    await browser.tabs.update(tabId, { active: true });
    await browser.windows.update(windowId, { focused: true });
  },
};

const linkDeps: LinkDeps = {
  setToken: sendDeps.setToken,
  getToken: sendDeps.getToken,
  readConnection,
  writeConnection: (state) => browser.storage.session.set({ [CONNECTION_KEY]: state }),
  armLogin,
  heal: () => void heal(),
  enqueueSync: () => void runner.enqueueSync(),
  signOut: () => signOut(sendDeps),
  signOutEyefinity: async () => {
    // Chrome clears the cookies of the whole registrable domain (eyefinity.com).
    await browser.browsingData.remove({ origins: ['https://pm.eyefinity.com'] }, { cookies: true });
    // Reload its open tabs: keepConnected decides by a tab's URL whether it is on the sign-in page.
    const tabs = await browser.tabs.query({ url: 'https://pm.eyefinity.com/*' });
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id === undefined) return;
        try {
          await reopenTab(browser.tabs, tab.id, EYEFINITY_CALENDAR_URL);
        } catch {
          return; // the tab is gone
        }
        const end = Date.now() + 20_000;
        while (Date.now() < end) {
          const now = await browser.tabs.get(tab.id).catch(() => null);
          if (!now || now.status === 'complete') return;
          await new Promise((r) => setTimeout(r, 500));
        }
      }),
    );
  },
  closeEyefinity: async () => {
    await browser.browsingData.remove({ origins: ['https://pm.eyefinity.com'] }, { cookies: true }).catch(() => undefined); // the next link clears them again
    if (healing) {
      await healing; // it may be opening the window right now, and writes the state it started with
      await browser.storage.session.set({ [CONNECTION_KEY]: EMPTY_CONNECTION });
    }
    await closeEyefinityWindows(browser.tabs, isEyefinityTab, (tabId) => reopenTab(browser.tabs, tabId, EYEFINITY_CALENDAR_URL));
  },
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The only place that holds the sign-in token and calls the server.
export default defineBackground(() => {
  // Content scripts run inside the EHR page and can read storage.local by default.
  // Restrict it to extension pages so what the panel keeps there is out of the page's reach.
  (browser.storage.local as unknown as { setAccessLevel?(o: { accessLevel: string }): Promise<void> })
    .setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
    .catch(() => undefined);

  // Clicking the toolbar icon opens the side panel, which stays open while the operator works the page.
  // Chrome only: Firefox uses sidebar_action, which WXT wires from the sidepanel entrypoint.
  (browser as unknown as { sidePanel?: { setPanelBehavior(o: { openPanelOnActionClick: boolean }): Promise<void> } })
    .sidePanel?.setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => undefined);

  // The keyboard shortcut (manifest "commands") runs the next step in the side panel, so the operator's hands stay on Eyefinity.
  (browser as unknown as { commands?: { onCommand: { addListener(f: (c: string) => void): void } } }).commands?.onCommand.addListener((command) => {
    if (command === 'next-step') browser.runtime.sendMessage({ type: 'SHORTCUT_NEXT' }).catch(() => undefined); // no panel open: nothing to do
  });

  // The run log used to be kept on disk, with patient names in it: remove what an older version left behind.
  void browser.storage.local.remove(RUN_LOG_KEY);

  // Keeps the server's copy of the Eyefinity calendar current: every 5 minutes, as a job in the runner's queue.
  // Creating an alarm with the same name replaces it, so this is safe on every start.
  browser.alarms.create(SYNC_ALARM, { periodInMinutes: 5, delayInMinutes: 1 });
  // Hourly, the next 60 days too (a plain data read: it never changes what the operator sees in Eyefinity).
  browser.alarms.create(SYNC_WIDE_ALARM, { periodInMinutes: 60, delayInMinutes: 3 });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SYNC_ALARM) void runner.enqueueSync();
    if (alarm.name === SYNC_WIDE_ALARM) void runner.enqueueSync(true);
    if (alarm.name === HEAL_ALARM) {
      void heal();
      void runner.renewHeldClaims();
      void runner.retryDue();
      void patientUpdatesDue().catch(() => undefined); // the next minute asks again
    }
  });

  // Every minute, and as soon as a tab closes: Eyefinity's window reopened and signed in again if needed.
  browser.alarms.create(HEAL_ALARM, { periodInMinutes: 1, delayInMinutes: 1 });
  browser.tabs.onRemoved.addListener((tabId) => {
    void forgetExamTab(tabId);
    void setExamClick(tabId, null);
    void heal();
    void readWebappTabs().then((ids) => (ids.includes(tabId) ? connectDeps.writeIds(ids.filter((x) => x !== tabId)) : undefined));
  });

  // Eyefinity's page just finished loading (signed in, F5, a new tab): sync now instead of waiting for the alarm, unless one worked a moment ago.
  browser.tabs.onUpdated.addListener((_tabId, change, tab) => {
    if (change.status !== 'complete' || !tab.url?.startsWith('https://pm.eyefinity.com/')) return;
    void (async () => {
      const { lastSync } = await readRunState();
      if (lastSync?.ok && Date.now() - lastSync.at < SYNC_ON_LOAD_QUIET_MS) return;
      await runner.enqueueSync();
    })().catch(() => undefined);
  });

  // Just signed in by the extension: land on Appointments > Calendar, not Eyefinity's home page.
  browser.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status !== 'complete') return;
    void (async () => {
      const until = (await browser.storage.session.get(CALENDAR_AFTER_SIGN_IN_KEY))[CALENDAR_AFTER_SIGN_IN_KEY] as number | undefined;
      const step = calendarAfterSignIn(tab.url, until, Date.now());
      if (step === 'wait') return;
      await browser.storage.session.remove(CALENDAR_AFTER_SIGN_IN_KEY);
      if (step === 'go') await browser.tabs.update(tabId, { url: EYEFINITY_CALENDAR_URL });
    })().catch(() => undefined); // the desk can still open the calendar by hand
  });

  // An exam window that was clicked "Save and Price Exam" and has since left the unsaved new-exam page: tell the service.
  // Unverified against live Eyefinity (see examSaveDetect.ts); the window is left open so the operator can see the priced exam.
  browser.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status !== 'complete') return;
    void (async () => {
      const clickedAt = (await readExamClicks())[tabId];
      if (clickedAt === undefined) return;
      const tabs = await readExamTabs();
      const visitId = Object.keys(tabs).find((v) => tabs[v] === tabId);
      if (visitId === undefined) return;
      if (!isSaveDone({ clickedAt, now: Date.now(), url: tab.url })) return;
      await setExamClick(tabId, null);
      const fill = (await readExamFills())[visitId];
      if (!fill || fill.savedAt !== undefined) return;
      try {
        await markExamSaved(visitId, fill.values, sendDeps);
        await patchExamFill(visitId, { savedAt: Date.now(), savedBy: 'detected', saveError: undefined });
      } catch (error) {
        await patchExamFill(visitId, { saveError: errorMessage(error) });
      }
    })().catch(() => undefined); // the operator can still press "Saved in Eyefinity"
  });

  // Installed or updated: Chrome leaves open web-app pages with the old bridge, which can no longer reach the extension.
  // Put a fresh copy into each, so the desk does not have to refresh (the old copy goes silent, see webapp-bridge.content.ts).
  browser.runtime.onInstalled.addListener(() => {
    void (async () => {
      const bridge = browser.runtime.getManifest().content_scripts?.find((c) => c.matches?.includes('https://scheduler.drpriya.com/*'));
      if (!bridge?.matches) return;
      for (const tab of await browser.tabs.query({ url: bridge.matches })) {
        if (tab.id) await browser.scripting.executeScript({ target: { tabId: tab.id }, files: ['/content-scripts/webapp-bridge.js'] }).catch(() => undefined);
      }
    })().catch(() => undefined);
  });

  runner.resume(); // the background restarted: carry on with anything left waiting

  // Visits whose exam is being filled right now: a second request for the same visit is refused, not run alongside.
  const filling = new Set<string>();

  browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    // From the Edit Exam page: "Save and Price Exam" was clicked. Remembered only for a known exam window.
    if (isExamSaveClickedMessage(message)) {
      const tabId = _sender.tab?.id;
      if (tabId !== undefined) {
        void (async () => {
          if (Object.values(await readExamTabs()).includes(tabId)) await setExamClick(tabId, Date.now());
        })().catch(() => undefined);
      }
      return undefined;
    }
    // A hidden Eyefinity tab has its own timers slowed down; this one is not, so the page's waits are timed here.
    if (isWakeAfterRequest(message)) {
      setTimeout(() => sendResponse(true), Math.min(Math.max(message.ms, 0), 5000));
      return true;
    }
    if (isMarkRequestCancelledRequest(message)) {
      (async (): Promise<MarkRequestCancelledResponse> => {
        try {
          await markRequestCancelled(message.id, sendDeps);
          return { ok: true };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isBookInEhrRequest(message)) {
      // From the web app: the desk just booked (or confirmed) this. The runner does it in the open Eyefinity tab now,
      // panel open or not, then shows the web app's tab again.
      (async (): Promise<BookInEhrResponse> => {
        if (!(await sendDeps.getToken())) return { ok: false, error: "ChartFill is not connected. Sign in to the Dr. Priya web app (or refresh it) to connect." };
        if (!(await findEyefinityTab())) return { ok: false, error: 'Eyefinity is not open in this browser. Open Appointments > Calendar there.' };
        await runner.enqueue(message.id, { returnTabId: _sender.tab?.id });
        return { ok: true };
      })().then(sendResponse, (error) => sendResponse({ ok: false, error: errorMessage(error) }));
      return true;
    }

    if (isSyncCalendarNowRequest(message)) {
      // From the side panel's refresh button, and from the web app's Refresh (`wait`: answer when the sync is over).
      (async (): Promise<SyncCalendarNowResponse> => {
        if (!(await sendDeps.getToken())) return { ok: false, error: "ChartFill is not connected. Sign in to the Dr. Priya web app (or refresh it) to connect." };
        const startedAt = Date.now();
        await runner.enqueueSync();
        if (!message.wait) return { ok: true, synced: false };
        // Our job is in the line or running until it is neither queued nor busy.
        const end = startedAt + SYNC_WAIT_MAX_MS;
        for (;;) {
          const { queue, busy } = await readRunState();
          if (busy?.id !== SYNC_JOB && !queue.includes(SYNC_JOB)) break;
          if (Date.now() >= end) break;
          await new Promise((r) => setTimeout(r, 500));
        }
        const { lastSync, syncWait } = await readRunState();
        const synced = lastSync?.ok === true && lastSync.at >= startedAt;
        const text = synced ? undefined : lastSync && lastSync.at >= startedAt ? lastSync.text : syncWait ?? undefined;
        return { ok: true, synced, ...(text ? { text } : {}) };
      })().then(sendResponse, (error) => sendResponse({ ok: false, error: errorMessage(error) }));
      return true;
    }

    if (isWebappTabRequest(message)) {
      const id = acceptWebappTab(_sender, import.meta.env.DEV);
      if (id !== null) void readWebappTabs().then((ids) => connectDeps.writeIds(addWebappTab(ids, id)));
      return undefined;
    }

    if (isConnectWebappRequest(message)) {
      // From the side panel's Connect button.
      (async (): Promise<ConnectWebappResponse> => {
        try {
          return { ok: true, result: await connectViaWebapp(connectDeps) };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isLinkSessionRequest(message) || isLinkStatusRequest(message) || isUnlinkSessionRequest(message)) {
      // From the web app's page (webapp-bridge.content.ts) only: a content script on an allowed web-app origin.
      const fromWebapp = Boolean(_sender.tab) && Boolean(_sender.url) && isAllowedWebappOrigin(new URL(_sender.url!).origin, import.meta.env.DEV);
      (async (): Promise<LinkSessionResponse | LinkStatusResponse | UnlinkSessionResponse> => {
        try {
          if (isLinkSessionRequest(message)) return await linkSession(message.token, fromWebapp, linkDeps);
          if (isLinkStatusRequest(message)) return await linkStatus(fromWebapp, linkDeps);
          return await unlinkSession(fromWebapp, linkDeps);
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isOpenEyefinityRequest(message)) {
      // From the web app's Sync Eyefinity button: one window for Eyefinity, opened on the calendar (Eyefinity asks for the
      // sign-in first when needed). Already open: bring that window forward instead of opening a second.
      (async (): Promise<OpenEyefinityResponse> => {
        try {
          // Not linked: Eyefinity would open on its sign-in page with no login to type in.
          if (!(await sendDeps.getToken())) return { ok: false, error: 'ChartFill is not connected. Refresh the web app page (F5), or sign out and in again.' };
          // The link may be opening Eyefinity's window right now: wait for it, so this finds that window instead of opening a second.
          if (healing) await healing;
          await armLogin();
          // From now on this browser session keeps Eyefinity open and signed in by itself, with fresh sign-in tries.
          await browser.storage.session.set({ [CONNECTION_KEY]: { connected: true, signInTries: 0 } satisfies ConnectionState });
          const tab = await findEyefinityTab();
          if (tab) {
            // The session ended (sign-in page, or Eyefinity's "logged out" page): load the calendar so the login is typed in.
            await reviveEyefinityTab(tab.id, {
              askStatus: (id) => browser.tabs.sendMessage(id, { type: 'EHR_STATUS' }) as Promise<EhrStatusResponse | undefined>,
              loadCalendar: (id) => browser.tabs.update(id, { url: EYEFINITY_CALENDAR_URL }),
            });
            if (tab.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true });
            await browser.tabs.update(tab.id, { active: true });
            return { ok: true, opened: false };
          }
          await openEyefinityWindow(true);
          return { ok: true, opened: true };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isEyefinityLoginRequest(message)) {
      // From the Eyefinity sign-in page's content script (eyefinity-login.content.ts), nowhere else.
      (async (): Promise<EyefinityLoginResponse> => {
        try {
          const at = _sender.url ? new URL(_sender.url) : null;
          if (!at || at.origin !== 'https://pm.eyefinity.com' || !at.pathname.toLowerCase().startsWith('/login')) return { ok: false, error: 'Not the Eyefinity sign-in page.' };
          const armed = (await browser.storage.session.get(LOGIN_ARMED_KEY))[LOGIN_ARMED_KEY];
          await browser.storage.session.remove(LOGIN_ARMED_KEY); // one attempt per press
          if (typeof armed !== 'number' || armed < Date.now()) return { ok: false, error: 'Press Sync Eyefinity in the web app to sign in.' };
          const login = await fetchEyefinityLogin(sendDeps);
          await browser.storage.session.set({ [CALENDAR_AFTER_SIGN_IN_KEY]: Date.now() + CALENDAR_AFTER_SIGN_IN_MS });
          return { ok: true, login };
        } catch (error) {
          // Too many this hour: stop the self-healing from asking again, and show the desk why.
          if (error instanceof EyefinityLimitError) await browser.storage.session.set({ [CONNECTION_KEY]: refuseSignIn(await readConnection(), error.message) });
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isRunEhrTaskRequest(message)) {
      // From the side panel's buttons and shortcut.
      runner.enqueue(message.id, { refill: message.refill }).then(() => sendResponse({ ok: true }), (error) => sendResponse({ ok: false, error: errorMessage(error) }));
      return true;
    }

    if (isStopEhrTaskRequest(message)) {
      // From the side panel's Stop this booking button.
      runner.stop(message.id).then(() => sendResponse({ ok: true }), (error) => sendResponse({ ok: false, error: errorMessage(error) }));
      return true;
    }

    if (isEhrTaskStatusRequest(message)) {
      runner.status(message.id).then(
        (s): EhrTaskStatusResponse => ({ ok: true, ...s }),
        (error): EhrTaskStatusResponse => ({ ok: false, error: errorMessage(error) }),
      ).then(sendResponse);
      return true;
    }

    if (isReadPatientRequest(message)) {
      // From the web app: what an existing patient's chart holds. Read-only, in a window of its own that is always closed.
      (async (): Promise<ReadPatientResponse> => {
        const tab = await findEyefinityTab();
        const url = tab ? (await browser.tabs.get(tab.id)).url : undefined;
        if (!url || new URL(url).pathname.toLowerCase().startsWith('/login')) return { ok: false, error: 'Open Eyefinity in this browser and sign in, then try again.' };
        return readPatient(message.patientId);
      })().then(sendResponse, (error) => sendResponse({ ok: false, error: errorMessage(error) }));
      return true;
    }

    if (isReadEhrDayRequest(message)) {
      // From the web app: a provider's day for the booking clash check. Read-only, and never changes the operator's view:
      // the visits are read by data (an open dialog or another provider on screen does not matter), and the view is never switched.
      (async (): Promise<ReadEhrDayResponse> => {
        try {
          const tabs = (await browser.tabs.query({ url: 'https://pm.eyefinity.com/*' })).filter((t) => !chartTabs.has(t.id ?? -1));
          const tab = tabs.find((t) => t.active) ?? tabs[0];
          if (!tab?.id) return { ok: false, error: 'Eyefinity is not open in this browser.' };
          const day = (await browser.tabs.sendMessage(tab.id, { type: 'READ_DAY', date: message.date, provider: message.provider, switchProvider: false })) as ReadDayResponse | undefined;
          if (!day) return { ok: false, error: 'Reload the Eyefinity page (F5) so the extension can update it.' };
          if (!day.ok) return { ok: false, error: /^The calendar is showing/.test(day.error) ? `Eyefinity's calendar is showing another provider, not ${message.provider}.` : day.error };
          return {
            ok: true,
            visits: day.appointments.map((a) => ({ startTime: a.startTime, endTime: a.endTime, type: a.appointmentType, patient: `${a.firstName} ${a.lastName}`.trim(), flags: a.icons ?? [], id: a.appointmentId })),
            areas: day.areas,
          };
        } catch {
          return { ok: false, error: 'Eyefinity did not answer.' };
        }
      })().then(sendResponse);
      return true;
    }

    if (isSendAppointmentsRequest(message)) {
      (async (): Promise<SendAppointmentsResponse> => {
        try {
          return { ok: true, ...(await sendAppointments(message.export, sendDeps)) };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isTestAppointmentsConnectionRequest(message)) {
      (async (): Promise<SendAppointmentsResponse> => {
        try {
          return { ok: true, ...(await testAppointmentsConnection(sendDeps)) };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isFetchPendingRequestsRequest(message)) {
      (async (): Promise<FetchPendingRequestsResponse> => {
        try {
          return { ok: true, requests: await listPendingRequests(sendDeps) };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isFetchExamWritebackRequest(message)) {
      (async (): Promise<FetchExamWritebackResponse> => {
        try {
          return { ok: true, items: await listExamWriteback(sendDeps) };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isFillExamRequest(message)) {
      // From the side panel's "Fill exam in Eyefinity": fills Edit Exam only; the operator presses Save and Price Exam.
      if (filling.has(message.visitId)) {
        sendResponse({ ok: false, error: 'This exam is already being filled.' });
        return undefined;
      }
      filling.add(message.visitId);
      fillExam(
        {
          fetchExamForm: (visitId) => fetchExamForm(visitId, sendDeps),
          openTab: async (visitId, url) => {
            // The visit's own window when it is still open (a second fill reloads it), else a new popup window of its own.
            const known = (await readExamTabs())[visitId];
            const open = known === undefined ? null : await browser.tabs.get(known).catch(() => null);
            if (open?.id) {
              await browser.tabs.update(open.id, { url, active: true });
              if (open.windowId !== undefined) await browser.windows.update(open.windowId, { focused: true });
              return open.id;
            }
            const created = (await browser.windows.create({ url, type: 'popup', width: 1280, height: 860, focused: true }))!.tabs![0]!;
            await setExamTab(visitId, created.id!);
            return created.id!;
          },
          tabUrl: async (tabId) => (await browser.tabs.get(tabId).catch(() => null))?.url,
          send: (tabId, m) => browser.tabs.sendMessage(tabId, m),
          sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
          now: () => Date.now(),
        },
        message.visitId,
      )
        .then(async (res) => {
          if (res.ok) await setExamFill(message.visitId, { report: res.report, problems: res.problems, values: res.values, filledAt: Date.now() });
          return res;
        })
        .finally(() => filling.delete(message.visitId))
        .then(sendResponse);
      return true;
    }

    if (isMarkExamSavedRequest(message)) {
      (async (): Promise<MarkExamSavedResponse> => {
        try {
          const fill = (await readExamFills())[message.visitId];
          await markExamSaved(message.visitId, fill?.values, sendDeps);
          await patchExamFill(message.visitId, { savedAt: Date.now(), savedBy: 'operator', saveError: undefined });
          // Done with its exam window: close it (onRemoved forgets it). Already closed by the operator is fine.
          const tabId = (await readExamTabs())[message.visitId];
          if (tabId !== undefined) await browser.tabs.remove(tabId).catch(() => undefined);
          return { ok: true };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isExamFillStatusRequest(message)) {
      // Never the values: they are only for the service.
      (async (): Promise<ExamFillStatusResponse> => {
        const fill = (await readExamFills())[message.visitId];
        if (!fill) return { ok: true, state: null };
        return { ok: true, state: { report: fill.report, problems: fill.problems, savedAt: fill.savedAt, saveError: fill.saveError } };
      })().then(sendResponse, (error) => sendResponse({ ok: false, error: errorMessage(error) }));
      return true;
    }

    if (isUndoExamSavedRequest(message)) {
      (async (): Promise<UndoExamSavedResponse> => {
        try {
          await undoExamSaved(message.visitId, sendDeps);
          await patchExamFill(message.visitId, { savedAt: undefined, savedBy: undefined, saveError: undefined });
          return { ok: true };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isMarkEhrConfirmationRequest(message)) {
      (async (): Promise<MarkEhrConfirmationResponse> => {
        try {
          await markEhrConfirmation(message.id, message.confirmation, sendDeps);
          return { ok: true };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isMarkRequestScheduledRequest(message)) {
      (async (): Promise<MarkRequestScheduledResponse> => {
        try {
          await markRequestScheduled(message.id, message.externalAppointmentId, message.slot, sendDeps, message.confirmation);
          return { ok: true };
        } catch (error) {
          return { ok: false, error: errorMessage(error) };
        }
      })().then(sendResponse);
      return true;
    }

    if (isSearchEhrPatientsRequest(message) || isEhrStatusRequest(message)) {
      // From the web app's page (webapp-bridge.content.ts). The EHR is read through the operator's own open Eyefinity tab.
      (async (): Promise<SearchEhrPatientsResponse | EhrStatusResponse> => {
        try {
          const tabs = await browser.tabs.query({ url: 'https://pm.eyefinity.com/*' });
          const calendar = await findEyefinityTab(); // the tab Connect signs in; an exam window left logged out must not answer for it
          const tab = tabs.find((t) => t.id === calendar?.id) ?? tabs.find((t) => t.active) ?? tabs[0];
          if (!tab?.id) return { ok: false, error: 'Open Eyefinity in this browser and sign in, then search again.' };
          const connection = isEhrStatusRequest(message) ? await readConnection() : null;
          if (connection && isStuck(connection, tab.url)) return { ok: false, error: stuckText(connection) };
          const answer = (await browser.tabs.sendMessage(tab.id, message)) as SearchEhrPatientsResponse | EhrStatusResponse | undefined;
          // No answer at all: the open Eyefinity tab still runs an older copy of the extension (it was reloaded after the tab opened).
          return answer ?? { ok: false, error: 'Reload the Eyefinity page (F5) so the extension can update it.' };
        } catch {
          return { ok: false, error: 'Eyefinity did not answer. Reload the Eyefinity page and try again.' };
        }
      })().then(sendResponse);
      return true;
    }

    return undefined;
  });
});
