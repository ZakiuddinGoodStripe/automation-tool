// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { declinedFills, planUpdate, readChart, saveButton, writeChart, type Chart, type PatientUpdate } from './chart';

const box = (name: string, value: string) => `<input id="patientDemographicsControl_${name}" value="${value}">`;
function page(values: Partial<Record<string, string>> = {}, race = 'White') {
  const v = { firstName: 'Ann', lastName: 'Lee', primaryPhone: '(555) 111-2222', email: 'ann@example.com', address1: '1 Main St', address2: '', city: 'Naples', state: 'FL', zipCode: '34102', ...values };
  document.body.innerHTML =
    Object.entries(v).map(([k, x]) => box(k, x!)).join('') +
    `<input type="checkbox" id="patientDemographicsControl_isBadPhonePrimary" checked>` +
    `<select id="patientDemographicsControl_race" multiple><option value="">Select</option><option value="6" ${race ? 'selected' : ''}>White</option></select>`;
  return readChart(document)!;
}

const update = (field: PatientUpdate['field'], from: PatientUpdate['from'], to: PatientUpdate['to']): PatientUpdate => ({
  id: 'u', externalPatientId: '7', firstName: 'Ann', lastName: 'Lee', field, from, to,
});
const phone = update('phone', { text: '5551112222' }, { text: '5559990000' });
const home = { line1: '1 Main St', city: 'Naples', state: 'FL', zip: '34102' };
const moved = update('address', home, { line1: '2 Oak Ave', city: 'Naples', state: 'FL', zip: '34103' });

describe('planUpdate', () => {
  it('writes over the value the patient saw, or over a blank', () => {
    expect(planUpdate(page(), phone)).toEqual({ kind: 'write', values: [['phone', '(555) 999-0000']] });
    expect(planUpdate(page({ primaryPhone: '' }), phone).kind).toBe('write');
  });

  it('does nothing when the chart already has the new value', () => {
    expect(planUpdate(page({ primaryPhone: '(555) 999-0000' }), phone)).toEqual({ kind: 'already' });
    expect(planUpdate(page({ address1: '2 Oak Ave', zipCode: '34103-1234' }), moved)).toEqual({ kind: 'already' });
  });

  it('leaves a value that was changed in Eyefinity, and another patient, to a person', () => {
    expect(planUpdate(page({ primaryPhone: '(555) 123-4567' }), phone).kind).toBe('needs_you');
    expect(planUpdate(page({ email: 'other@x.com' }), update('email', { text: 'ann@example.com' }, { text: 'n@x.com' })).kind).toBe('needs_you');
    expect(planUpdate(page({ lastName: 'Smith' }), phone)).toEqual({ kind: 'needs_you', note: 'The chart is for Ann Smith, not Ann Lee.' });
    expect(planUpdate(page({ address1: '9 Elm' }), moved).kind).toBe('needs_you');
  });

  it('writes a whole address, ZIP first, splitting a long street over both boxes', () => {
    expect(planUpdate(page(), moved)).toEqual({ kind: 'write', values: [['zip', '34103'], ['city', 'Naples'], ['state', 'FL'], ['address1', '2 Oak Ave'], ['address2', '']] });
    const long = update('address', home, { ...home, line1: '1234 Long Boulevard Name North, Apartment 12' });
    expect(planUpdate(page(), long)).toMatchObject({ values: expect.arrayContaining([['address1', '1234 Long Boulevard Name North'], ['address2', 'Apartment 12']]) });
    const tooLong = update('address', home, { ...home, line1: 'x'.repeat(36) });
    expect(planUpdate(page(), tooLong).kind).toBe('needs_you');
  });

  it('leaves the street boxes alone when only the city or ZIP changed', () => {
    const chart: Chart = page({ address2: 'Apt 4' });
    const zipOnly = update('address', { ...home, line1: '1 Main St, Apt 4' }, { ...home, line1: '1 Main St, Apt 4', zip: '34109' });
    expect(planUpdate(chart, zipOnly)).toEqual({ kind: 'write', values: [['zip', '34109'], ['city', 'Naples'], ['state', 'FL']] });
  });
});

describe('the chart page', () => {
  it('is not read before the patient is in it, and names empty required fields', () => {
    page({ firstName: '' });
    expect(readChart(document)).toBeNull();
    expect(page({}, '').emptyRequired).toEqual(['Race']);
  });

  it('finds Save only when it can be clicked, and says why not', () => {
    const shownAll = () => true;
    document.body.innerHTML = '';
    expect(saveButton(document, shownAll)).toBe("Eyefinity's Save button is not on the chart.");
    document.body.innerHTML = '<button id="btnSave" disabled>Save</button>';
    expect(saveButton(document, shownAll)).toBe("Eyefinity's Save button stayed greyed out.");
    expect(saveButton(document, () => false)).toBe("Eyefinity's Save button is hidden.");
    (document.getElementById('btnSave') as HTMLButtonElement).disabled = false;
    expect(saveButton(document, shownAll)).toBe(document.getElementById('btnSave'));
  });

  it('types the value, tells the page, and clears the bad-phone tick', async () => {
    page();
    const input = document.getElementById('patientDemographicsControl_primaryPhone') as HTMLInputElement;
    let changes = 0;
    input.addEventListener('change', () => changes++);
    await writeChart(document, [['phone', '(555) 999-0000']], async () => undefined);
    expect(input.value).toBe('(555) 999-0000');
    expect(changes).toBe(1);
    expect((document.getElementById('patientDemographicsControl_isBadPhonePrimary') as HTMLInputElement).checked).toBe(false);
  });
});

const full = (opts: { sex?: string; dob?: boolean } = {}) => {
  page();
  const select = (name: string, options: string[], on = '', extra = '') =>
    `<select id="patientDemographicsControl_${name}" ${extra}><option value="">Select</option>${options.map((o, i) => `<option value="${i + 1}" ${o === on ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
  document.body.insertAdjacentHTML(
    'beforeend',
    (opts.dob === false ? '' : box('dateOfBirth', '1/2/1980')) +
      (opts.sex ?? '<input type="radio" name="x_sex" value="M"><input type="radio" name="x_sex" value="F" checked>') +
      select('primaryPhoneType', ['Mobile', 'Home', 'Work'], 'Home') +
      select('referral', ['Friend', 'Internet Search']) +
      select('preferredLanguage', ['English', 'Spanish; Castilian'], 'English') +
      select('communicationPreference', ['Email', 'Mail', 'Phone']) +
      select('ethnicity', ['Declined to Specify']),
  );
  return readChart(document)!;
};

describe('the other chart fields', () => {
  it('reads them, blank as "", and a missing control as null without losing the chart', () => {
    expect(full()).toMatchObject({ dateOfBirth: '1980-01-02', birthSex: 'female', phoneType: 'home', referredBy: '', language: 'English', preferredContact: '', ethnicity: '' });
    expect(page()).toMatchObject({ phone: '(555) 111-2222', dateOfBirth: null, birthSex: null, phoneType: null, referredBy: null, language: null, preferredContact: null, ethnicity: null });
    // Two sex groups: neither is guessed.
    const two = '<input type="radio" name="x_sex" value="M"><input type="radio" name="x_sex" value="F"><input type="radio" name="y_sex" value="M">';
    expect(full({ sex: two }).birthSex).toBeNull();
    expect(full({ sex: '<select id="patientDemographicsControl_gender"><option value="1" selected>Male</option></select>' }).birthSex).toBe('male');
  });

  it('writes over blank or the value seen, by the exact option, and nothing else', () => {
    const language = update('language', { text: 'English' }, { text: 'Spanish; Castilian' });
    expect(planUpdate(full(), language)).toEqual({ kind: 'write', values: [['language', 'Spanish; Castilian']] });
    expect(planUpdate(full(), update('referred_by', { text: '' }, { text: 'friend' }))).toEqual({ kind: 'write', values: [['referredBy', 'Friend']] });
    expect(planUpdate(full(), update('referred_by', { text: '' }, { text: 'Newspaper' }))).toEqual({ kind: 'needs_you', note: `Eyefinity's Referred By list has no "Newspaper". Choose it there yourself.` });
    expect(planUpdate(full(), update('phone_type', { text: 'mobile' }, { text: 'work' })).kind).toBe('needs_you'); // Home there now
    expect(planUpdate(full(), update('phone_type', { text: 'mobile' }, { text: 'home' }))).toEqual({ kind: 'already' });
    expect(planUpdate(full(), update('birth_sex', { text: 'female' }, { text: 'male' }))).toEqual({ kind: 'write', values: [['birthSex', 'Male']] });
    expect(planUpdate(full(), update('date_of_birth', { text: '1980-01-02' }, { text: '1981-03-04' }))).toEqual({ kind: 'write', values: [['dateOfBirth', '03/04/1981']] });
    expect(planUpdate(full(), update('date_of_birth', { text: '1970-01-01' }, { text: '1981-03-04' })).kind).toBe('needs_you');
    expect(planUpdate(full({ dob: false }), update('date_of_birth', { text: '' }, { text: '1981-03-04' })).kind).toBe('needs_you');
  });

  it('changes a name only from the one seen', () => {
    const name = update('name', { firstName: 'Ann', lastName: 'Lee' }, { firstName: 'Anne', lastName: 'Lee' });
    expect(planUpdate(page(), name)).toEqual({ kind: 'write', values: [['firstName', 'Anne'], ['lastName', 'Lee']] });
    expect(planUpdate(page({ firstName: 'Anne' }), name)).toEqual({ kind: 'already' });
    expect(planUpdate(page({ firstName: 'Annie' }), name).kind).toBe('needs_you');
    // Another change of the same group is accepted on the new name.
    expect(planUpdate(page({ firstName: 'Anne' }), phone, name.to).kind).toBe('write');
    expect(planUpdate(page({ firstName: 'Anne' }), phone).kind).toBe('needs_you');
  });

  it('writes the date, the radio and the drop-downs, redrawing the drop-downs', async () => {
    full();
    const redrawn: string[] = [];
    await writeChart(
      document,
      [['dateOfBirth', '03/04/1981'], ['birthSex', 'Male'], ['language', 'Spanish; Castilian'], ['race', 'White'], ['ethnicity', 'Declined to Specify']],
      async () => undefined,
      (s) => redrawn.push(s),
    );
    expect(readChart(document)).toMatchObject({ dateOfBirth: '1981-03-04', birthSex: 'male', language: 'Spanish; Castilian', ethnicity: 'Declined to Specify' });
    expect(redrawn).toEqual(['#patientDemographicsControl_preferredLanguage', '#patientDemographicsControl_ethnicity']); // race held White already
  });

  it('never puts Declined to Specify over a race or ethnicity that loaded late', async () => {
    full();
    const ethnicity = document.getElementById('patientDemographicsControl_ethnicity') as HTMLSelectElement;
    ethnicity.add(new Option('Not Hispanic Or Latino', '9', true, true));
    await writeChart(document, [['ethnicity', 'Declined to Specify']], async () => undefined);
    expect(readChart(document)!.ethnicity).toBe('Not Hispanic Or Latino');
  });

  it('offers Declined to Specify only for a blank race or ethnicity that lists it', () => {
    expect(declinedFills(full())).toEqual([['ethnicity', 'Declined to Specify']]);
    expect(declinedFills(page({}, ''))).toEqual([]); // no such option in this list
  });
});
