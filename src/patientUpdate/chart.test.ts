// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { planUpdate, readChart, saveButton, writeChart, type Chart, type PatientUpdate } from './chart';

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
