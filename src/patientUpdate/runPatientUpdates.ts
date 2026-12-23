import { planUpdate, type Chart, type PatientUpdate, type ChartKey } from './chart';

export interface PatientUpdateDeps {
  list(): Promise<PatientUpdate[]>;
  report(id: string, status: 'done' | 'needs_you', note?: string): Promise<void>;
  /** A window of its own: the calendar tab is never touched. */
  openTab(url: string): Promise<number>;
  closeTab(tabId: number): Promise<void>;
  reloadTab(tabId: number): Promise<void>;
  tabUrl(tabId: number): Promise<string | undefined>;
  readChart(tabId: number): Promise<Chart | null | undefined>;
  /** Types the values and presses Eyefinity's Save once. `pressed` false: Save was not pressed. */
  save(tabId: number, values: [ChartKey, string][]): Promise<{ ok: boolean; pressed: boolean; error?: string }>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export const chartUrl = (externalPatientId: string) => `https://pm.eyefinity.com/Patient/Demographics?id=${encodeURIComponent(externalPatientId)}`;

const signInPage = (url: string | undefined) => /^https:\/\/pm\.eyefinity\.com\/login/i.test(url ?? '');

/** Eyefinity is signed out: every change stays waiting. */
class SignedOut extends Error {}

/** The chart once it has loaded and stopped changing, or null after `waitMs`. */
async function loadedChart(deps: PatientUpdateDeps, tabId: number, waitMs: number): Promise<Chart | null> {
  const end = deps.now() + waitMs;
  let last = '';
  while (deps.now() < end) {
    await deps.sleep(1000);
    if (signInPage(await deps.tabUrl(tabId))) throw new SignedOut();
    const chart = await deps.readChart(tabId).catch(() => null); // the page is still loading its scripts
    const text = chart ? JSON.stringify(chart) : '';
    if (chart && text === last) return chart;
    last = text;
  }
  return null;
}

async function apply(deps: PatientUpdateDeps, u: PatientUpdate, tabId: number): Promise<{ status: 'done' | 'needs_you'; note?: string }> {
  const needs = (note: string) => ({ status: 'needs_you' as const, note });
  const chart = await loadedChart(deps, tabId, 30_000);
  if (!chart) return needs("Eyefinity did not open this patient's chart.");
  const plan = planUpdate(chart, u);
  if (plan.kind === 'already') return { status: 'done' };
  if (plan.kind === 'needs_you') return needs(plan.note);

  // A lost reply (the page moved on) is settled by reading the chart again, like any other.
  const saved = await deps.save(tabId, plan.values).catch(() => ({ ok: false, pressed: true, error: undefined }));
  if (!saved.ok && !saved.pressed) return needs(saved.error ?? 'Could not fill the chart.');
  await deps.sleep(6000); // let the save reach Eyefinity before the page is reloaded
  await deps.reloadTab(tabId);
  const after = await loadedChart(deps, tabId, 30_000);
  if (after && planUpdate(after, u).kind === 'already') return { status: 'done' };
  const empty = after?.emptyRequired.length ? ` Empty in the chart: ${after.emptyRequired.join(', ')}.` : '';
  return needs(`Eyefinity did not save it.${empty}`);
}

/** Writes each waiting change into its patient's chart, one at a time. */
export async function runPatientUpdates(deps: PatientUpdateDeps): Promise<void> {
  for (const u of await deps.list()) {
    const tabId = await deps.openTab(chartUrl(u.externalPatientId));
    try {
      const { status, note } = await apply(deps, u, tabId);
      await deps.report(u.id, status, note);
    } catch (error) {
      if (error instanceof SignedOut) return;
      throw error;
    } finally {
      await deps.closeTab(tabId).catch(() => undefined);
    }
  }
}
