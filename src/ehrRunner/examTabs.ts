/**
 * The tabs opened for "Open exam and fill", by visit. They are kept apart from the calendar tab that calendar sync,
 * bookings and patient search drive, which is why every lookup of "the Eyefinity tab" skips them. In session storage,
 * so a restarted service worker still knows them.
 */
export const EXAM_TABS_KEY = 'examTabs';

export async function readExamTabs(): Promise<Record<string, number>> {
  return ((await browser.storage.session.get(EXAM_TABS_KEY))[EXAM_TABS_KEY] as Record<string, number> | undefined) ?? {};
}

/** Records (tabId) or forgets (null) the exam tab of a visit. */
export async function setExamTab(visitId: string, tabId: number | null): Promise<void> {
  const tabs = await readExamTabs();
  if (tabId === null) delete tabs[visitId];
  else tabs[visitId] = tabId;
  await browser.storage.session.set({ [EXAM_TABS_KEY]: tabs });
}

/** Forgets a tab that was closed, whichever visit it belonged to. */
export async function forgetExamTab(tabId: number): Promise<void> {
  const tabs = await readExamTabs();
  const visit = Object.keys(tabs).find((v) => tabs[v] === tabId);
  if (visit !== undefined) await setExamTab(visit, null);
}
