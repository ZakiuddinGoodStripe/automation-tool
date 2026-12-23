import { describe, expect, it, vi } from 'vitest';
import { runPatientUpdates, type PatientUpdateDeps } from './runPatientUpdates';
import type { Chart, PatientUpdate } from './chart';

const chart: Chart = { firstName: 'Ann', lastName: 'Lee', phone: '(555) 111-2222', email: '', address1: '', address2: '', city: '', state: '', zip: '', emptyRequired: [] };
const update: PatientUpdate = { id: 'u1', externalPatientId: '7', firstName: 'Ann', lastName: 'Lee', field: 'phone', from: { text: '5551112222' }, to: { text: '5559990000' } };

/** A chart that takes what Save writes, unless `refuses`. */
function fake(opts: { refuses?: boolean; emptyRequired?: string[]; signedOut?: boolean } = {}) {
  let held = { ...chart, emptyRequired: opts.emptyRequired ?? [] };
  let clock = 0;
  const deps = {
    list: vi.fn(async () => [update]),
    report: vi.fn(async () => undefined),
    openTab: vi.fn(async () => 5),
    closeTab: vi.fn(async () => undefined),
    reloadTab: vi.fn(async () => undefined),
    tabUrl: vi.fn(async () => (opts.signedOut ? 'https://pm.eyefinity.com/Login' : 'https://pm.eyefinity.com/Patient/Demographics?id=7')),
    readChart: vi.fn(async () => held),
    save: vi.fn(async (_tab: number, values: [string, string][]) => {
      if (!opts.refuses) held = { ...held, ...Object.fromEntries(values) };
      return { ok: true, pressed: true };
    }),
    sleep: async (ms: number) => void (clock += ms),
    now: () => clock,
  };
  return deps satisfies PatientUpdateDeps;
}

describe('runPatientUpdates', () => {
  it("opens the patient's chart, saves once, reads it back and reports done", async () => {
    const deps = fake();
    await runPatientUpdates(deps);
    expect(deps.openTab).toHaveBeenCalledWith('https://pm.eyefinity.com/Patient/Demographics?id=7');
    expect(deps.save).toHaveBeenCalledTimes(1);
    expect(deps.reloadTab).toHaveBeenCalled();
    expect(deps.report).toHaveBeenCalledWith('u1', 'done', undefined);
    expect(deps.closeTab).toHaveBeenCalledWith(5);
  });

  it('says which required field is empty when Eyefinity did not take the save', async () => {
    const deps = fake({ refuses: true, emptyRequired: ['Race'] });
    await runPatientUpdates(deps);
    expect(deps.report).toHaveBeenCalledWith('u1', 'needs_you', 'Eyefinity did not save it. Empty in the chart: Race.');
  });

  it('keeps the change waiting when Eyefinity is signed out', async () => {
    const deps = fake({ signedOut: true });
    await runPatientUpdates(deps);
    expect(deps.report).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.closeTab).toHaveBeenCalledWith(5);
  });
});
