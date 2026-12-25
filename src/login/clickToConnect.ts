// The desk clicked "Click to connect" while an Eyefinity tab is open.
export interface ClickToConnectDeps {
  /** Asks the Eyefinity page whether it is signed in and usable; rejects when the page has no ChartFill to answer. */
  askStatus(tabId: number): Promise<{ ok: boolean } | undefined>;
  loadCalendar(tabId: number): Promise<unknown>;
}

const NO_ANSWER_MS = 3_000;

/**
 * Loads the calendar when the open tab cannot be used: the sign-in page, "You have successfully logged out", or any other
 * page that says it is not ready. Signed out, Eyefinity then shows its sign-in page and the armed login is typed in.
 * A usable page is left as it is, and so is one too busy to answer: a booking may be running in it.
 */
export async function reviveEyefinityTab(tabId: number, deps: ClickToConnectDeps): Promise<void> {
  const answer = await Promise.race([
    deps.askStatus(tabId).then((r) => r?.ok === true, () => false),
    new Promise<'busy'>((r) => setTimeout(() => r('busy'), NO_ANSWER_MS)),
  ]);
  if (answer === false) await deps.loadCalendar(tabId);
}
