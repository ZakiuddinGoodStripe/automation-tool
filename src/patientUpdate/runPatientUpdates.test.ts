import { describe, expect, it, vi } from 'vitest';
import { runPatientUpdates, type PatientUpdateDeps } from './runPatientUpdates';
import type { Chart, PatientUpdate } from './chart';

const chart: Chart = {
  firstName: 'Ann', lastName: 'Lee', phone: '(555) 111-2222', email: '', address1: '', address2: '', city: '', state: '', zip: '', emptyRequired: [],
  dateOfBirth: '1980-01-02', birthSex: null, phoneType: null, referredBy: null, language: null, preferredContact: null, race: null, ethnicity: null, choices: {}, locked: [],
};
const update: PatientUpdate = { id: 'u1', externalPatientId: '7', firstName: 'Ann', lastName: 'Lee', field: 'phone', from: { text: '5551112222' }, to: { text: '5559990000' } };

/** A chart that takes what Save writes, unless `refuses`. */
function fake(opts: { refuses?: boolean; emptyRequired?: string[]; signedOut?: boolean; updates?: PatientUpdate[]; chart?: Partial<Chart>; pressed?: false } = {}) {
  let held: Chart = { ...chart, emptyRequired: opts.emptyRequired ?? [], ...opts.chart };
  let clock = 0;
  const deps = {
    list: vi.fn(async () => opts.updates ?? [update]),
    report: vi.fn(async () => undefined),
    openTab: vi.fn(async () => 5),
    closeTab: vi.fn(async () => undefined),
    reloadTab: vi.fn(async () => undefined),
    tabUrl: vi.fn(async () => (opts.signedOut ? 'https://pm.eyefinity.com/Login' : 'https://pm.eyefinity.com/Patient/Demographics?id=7')),
    readChart: vi.fn(async () => held),
    save: vi.fn(async (_tab: number, values: [string, string][]): Promise<{ ok: boolean; pressed: boolean; error?: string }> => {
      if (opts.pressed === false) return { ok: false, pressed: false, error: "Eyefinity's Save button stayed greyed out." };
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

const change = (id: string, field: PatientUpdate['field'], from: PatientUpdate['from'], to: PatientUpdate['to'], externalPatientId = '7'): PatientUpdate => ({
  id, externalPatientId, firstName: 'Ann', lastName: 'Lee', field, from, to,
});
const rename = change('n', 'name', { firstName: 'Ann', lastName: 'Lee' }, { firstName: 'Anne', lastName: 'Leigh' });
const mail = change('e', 'email', { text: '' }, { text: 'a@x.com' });
const reports = (deps: { report: { mock: { calls: unknown[][] } } }) => deps.report.mock.calls;

describe('runPatientUpdates, one patient with several changes', () => {
  it('opens the chart once and saves once, name and phone together', async () => {
    const deps = fake({ updates: [update, rename, mail] });
    await runPatientUpdates(deps);
    expect(deps.openTab).toHaveBeenCalledTimes(1);
    expect(deps.save).toHaveBeenCalledTimes(1);
    expect(deps.save.mock.calls[0]![1]).toEqual([['phone', '(555) 999-0000'], ['firstName', 'Anne'], ['lastName', 'Leigh'], ['email', 'a@x.com']]);
    expect(deps.reloadTab).toHaveBeenCalledTimes(1);
    expect(reports(deps)).toEqual([['u1', 'done', undefined], ['n', 'done', undefined], ['e', 'done', undefined]]);
  });

  it('takes a name already changed by an earlier run', async () => {
    const deps = fake({ updates: [update, rename], chart: { firstName: 'Anne', lastName: 'Leigh' } });
    await runPatientUpdates(deps);
    expect(deps.save.mock.calls[0]![1]).toEqual([['phone', '(555) 999-0000']]);
    expect(reports(deps)).toEqual([['u1', 'done', undefined], ['n', 'done', undefined]]);
  });

  it('leaves a value changed in Eyefinity and still writes the others', async () => {
    const deps = fake({ updates: [update, mail], chart: { phone: '(555) 123-4567' } });
    await runPatientUpdates(deps);
    expect(deps.save.mock.calls[0]![1]).toEqual([['email', 'a@x.com']]);
    expect(reports(deps)).toEqual([['u1', 'needs_you', 'Eyefinity has (555) 123-4567, which was changed there.'], ['e', 'done', undefined]]);
  });

  it('does not stop the phone over a date of birth box that is not there', async () => {
    const dob = change('d', 'date_of_birth', { text: '1980-01-02' }, { text: '1981-03-04' });
    const deps = fake({ updates: [dob, update], chart: { dateOfBirth: null } });
    await runPatientUpdates(deps);
    expect(reports(deps)).toEqual([['d', 'needs_you', "Eyefinity's Date of Birth box was not found. Change it there yourself."], ['u1', 'done', undefined]]);
  });

  it('fills a blank race only along with a write, and never over one', async () => {
    const choices = { race: ['White', 'Declined to Specify'], ethnicity: ['Declined to Specify'] };
    const blank = fake({ chart: { race: '', ethnicity: 'Hispanic Or Latino', choices } });
    await runPatientUpdates(blank);
    expect(blank.save.mock.calls[0]![1]).toEqual([['phone', '(555) 999-0000'], ['race', 'Declined to Specify']]);

    const nothing = fake({ chart: { phone: '(555) 999-0000', race: '', choices } });
    await runPatientUpdates(nothing);
    expect(nothing.save).not.toHaveBeenCalled();
    expect(reports(nothing)).toEqual([['u1', 'done', undefined]]);
  });

  it('says Save was not pressed for every change that was to be written', async () => {
    const deps = fake({ updates: [update, mail], pressed: false });
    await runPatientUpdates(deps);
    expect(reports(deps).map((c) => c[2])).toEqual(["Eyefinity's Save button stayed greyed out.", "Eyefinity's Save button stayed greyed out."]);
  });

  it('keeps each patient apart', async () => {
    const deps = fake({ updates: [update, change('x', 'email', { text: '' }, { text: 'b@x.com' }, '8')] });
    await runPatientUpdates(deps);
    expect(deps.openTab.mock.calls).toEqual([['https://pm.eyefinity.com/Patient/Demographics?id=7'], ['https://pm.eyefinity.com/Patient/Demographics?id=8']]);
    expect(deps.save).toHaveBeenCalledTimes(2);
  });
});
