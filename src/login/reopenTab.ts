// Load a tab's page fresh with a GET navigation instead of reloading it. Reloading a tab that shows the result of a
// POSTed form (the sign-in page after a submit) makes Chrome ask "Confirm Form Resubmission"; if that is cancelled
// the page never loads and the sign-in content script never runs. A GET navigation never prompts.

export interface ReopenTabsApi {
  get(tabId: number): Promise<{ url?: string; pendingUrl?: string }>;
  update(tabId: number, props: { url: string }): Promise<unknown>;
}

export async function reopenTab(tabs: ReopenTabsApi, tabId: number, fallbackUrl: string): Promise<void> {
  const tab = await tabs.get(tabId);
  const url = (tab.url || tab.pendingUrl || fallbackUrl).split('#', 1)[0] ?? fallbackUrl; // a fragment-only same-URL navigation would not load
  await tabs.update(tabId, { url });
}
