// The web app asks what an existing patient's chart holds now. Reads only: nothing on the page is touched.
import type { ReadPatientResponse } from '../messages';
import { chartUrl, loadedChart, SignedOut, type ChartTabDeps } from './runPatientUpdates';

async function read(deps: ChartTabDeps, patientId: string): Promise<ReadPatientResponse> {
  let tabId: number | undefined;
  try {
    tabId = await deps.openTab(chartUrl(patientId));
    const chart = await loadedChart(deps, tabId, 30_000);
    if (!chart) return { ok: false, error: "Eyefinity did not open this patient's chart." };
    const { birthSex, phoneType, referredBy, language, preferredContact } = chart;
    return { ok: true, details: { birthSex, phoneType, referredBy, language, preferredContact } };
  } catch (error) {
    if (error instanceof SignedOut) return { ok: false, error: 'Eyefinity is signed out. Sign in there, then try again.' };
    return { ok: false, error: "Could not read this patient's chart in Eyefinity." };
  } finally {
    if (tabId !== undefined) await deps.closeTab(tabId).catch(() => undefined);
  }
}

/** Two requests for the same patient at once share one window. */
export function createPatientReader(deps: ChartTabDeps): (patientId: string) => Promise<ReadPatientResponse> {
  const running = new Map<string, Promise<ReadPatientResponse>>();
  return (patientId) => {
    let one = running.get(patientId);
    if (!one) {
      one = read(deps, patientId).finally(() => running.delete(patientId));
      running.set(patientId, one);
    }
    return one;
  };
}
