// Staff signed out of the web app: Eyefinity's windows go too.
export interface TabsApi {
  query(q: { windowId?: number }): Promise<{ id?: number; windowId?: number; url?: string; pendingUrl?: string }[]>;
  remove(tabId: number): Promise<void>;
}

/**
 * Closes every Eyefinity tab that has a window to itself (ChartFill's own windows always do). A tab the operator keeps
 * among others in a normal window is left open and handed to `keep`, which reloads it to the sign-in page.
 */
export async function closeEyefinityWindows(tabs: TabsApi, isEyefinity: (t: { url?: string; pendingUrl?: string }) => boolean, keep: (tabId: number) => Promise<void>): Promise<void> {
  const all = await tabs.query({});
  await Promise.all(
    all.filter(isEyefinity).map(async (tab) => {
      if (tab.id === undefined) return;
      const alone = all.filter((t) => t.windowId === tab.windowId).length === 1;
      await (alone ? tabs.remove(tab.id) : keep(tab.id)).catch(() => undefined); // already gone
    }),
  );
}
