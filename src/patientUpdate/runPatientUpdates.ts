import { declinedFills, planUpdate, type Chart, type PatientUpdate, type ChartKey } from './chart';

/** A chart in a window of its own: the calendar tab is never touched. */
export interface ChartTabDeps {
  openTab(url: string): Promise<number>;
  closeTab(tabId: number): Promise<void>;
  tabUrl(tabId: number): Promise<string | undefined>;
  readChart(tabId: number): Promise<Chart | null | undefined>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface PatientUpdateDeps extends ChartTabDeps {
  list(): Promise<PatientUpdate[]>;
  report(id: string, status: 'done' | 'needs_you', note?: string): Promise<void>;
  reloadTab(tabId: number): Promise<void>;
  /** Types the values and presses Eyefinity's Save once. `pressed` false: Save was not pressed. */
  save(tabId: number, values: [ChartKey, string][]): Promise<{ ok: boolean; pressed: boolean; error?: string }>;
}

export const chartUrl = (externalPatientId: string) => `https://pm.eyefinity.com/Patient/Demographics?id=${encodeURIComponent(externalPatientId)}`;

const signInPage = (url: string | undefined) => /^https:\/\/pm\.eyefinity\.com\/login/i.test(url ?? '');

/** Eyefinity is signed out: every change stays waiting. */
export class SignedOut extends Error {}

/** A drop-down with nothing in it may still be loading: waited for this long, then taken as it is. */
const LISTS_WAIT_MS = 15_000;

/** The chart once it has loaded and stopped changing, or null after `waitMs`. */
export async function loadedChart(deps: ChartTabDeps, tabId: number, waitMs: number): Promise<Chart | null> {
  const end = deps.now() + waitMs;
  const listsEnd = deps.now() + LISTS_WAIT_MS;
  let last = '';
  while (deps.now() < end) {
    await deps.sleep(1000);
    if (signInPage(await deps.tabUrl(tabId))) throw new SignedOut();
    const chart = await deps.readChart(tabId).catch(() => null); // the page is still loading its scripts
    const text = chart ? JSON.stringify(chart) : '';
    const listsLoading = Object.values(chart?.choices ?? {}).some((c) => !c.length) && deps.now() < listsEnd;
    if (chart && text === last && !listsLoading) return chart;
    last = text;
  }
  return null;
}

type Result = { status: 'done' | 'needs_you'; note?: string };
const done: Result = { status: 'done' };
const needs = (note: string): Result => ({ status: 'needs_you', note });

/** All of one patient's waiting changes against their open chart: one write, one Save, one result each. */
async function apply(deps: PatientUpdateDeps, updates: PatientUpdate[], tabId: number): Promise<Result[]> {
  const chart = await loadedChart(deps, tabId, 30_000);
  if (!chart) return updates.map(() => needs("Eyefinity did not open this patient's chart."));
  const renamedTo = updates.find((u) => u.field === 'name')?.to;
  const plans = updates.map((u) => planUpdate(chart, u, renamedTo));
  const results = plans.map((p) => (p.kind === 'needs_you' ? needs(p.note) : done));
  const writing = plans.flatMap((p, i) => (p.kind === 'write' ? [i] : []));
  if (!writing.length) return results;
  const values = [...plans.flatMap((p) => (p.kind === 'write' ? p.values : [])), ...declinedFills(chart)];

  // A lost reply (the page moved on) is settled by reading the chart again, like any other.
  const saved = await deps.save(tabId, values).catch(() => ({ ok: false, pressed: true, error: undefined }));
  if (!saved.ok && !saved.pressed) {
    for (const i of writing) results[i] = needs(saved.error ?? 'Could not fill the chart.');
    return results;
  }
  await deps.sleep(6000); // let the save reach Eyefinity before the page is reloaded
  await deps.reloadTab(tabId);
  const after = await loadedChart(deps, tabId, 30_000);
  const empty = after?.emptyRequired.length ? ` Empty in the chart: ${after.emptyRequired.join(', ')}.` : '';
  for (const i of writing) {
    if (!after || planUpdate(after, updates[i]!, renamedTo).kind !== 'already') results[i] = needs(`Eyefinity did not save it.${empty}`);
  }
  return results;
}

/** Writes the waiting changes into the charts, one patient at a time. */
export async function runPatientUpdates(deps: PatientUpdateDeps): Promise<void> {
  const patients = new Map<string, PatientUpdate[]>();
  for (const u of await deps.list()) patients.set(u.externalPatientId, [...(patients.get(u.externalPatientId) ?? []), u]);
  for (const [patientId, updates] of patients) {
    const tabId = await deps.openTab(chartUrl(patientId));
    try {
      const results = await apply(deps, updates, tabId);
      for (const [i, { status, note }] of results.entries()) await deps.report(updates[i]!.id, status, note);
    } catch (error) {
      if (error instanceof SignedOut) return;
      throw error;
    } finally {
      await deps.closeTab(tabId).catch(() => undefined);
    }
  }
}
