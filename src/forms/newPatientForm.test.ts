// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { captureSchema } from '../capture/captureSchema';
import { bindSpecs } from '../capture/bindFields';
import { buildRequest } from '../capture/buildRequest';
import { planWriteBack } from '../capture/planWriteBack';
import { applyWrites, undoWrites } from '../capture/applyWrites';
import { detectForm } from './detectForm';
import { formRegistry } from './registry';
import { newPatientFormConfig as config } from './newPatientForm.config';
import { toPatientFormValues, toEhrPhone, type PendingRequest } from '../appointments/pendingRequests';

// Structure taken from the read-only capture of the real "Add New Patient" form (2026-11-28): same ids and classes,
// including the hidden patient SEARCH boxes (`ui-id-6_*`, class patientSearch_*) whose ids end like the patient
// fields, the radio group whose radios share one id, and the option wording ("Jr.", "Mobile"). No patient data.
const options = (...t: string[]) => t.map((x) => `<option value="${x}">${x}</option>`).join('');
const page = (opts: { patientShown?: boolean } = {}) => `
  <div id="addApptModal" class="modal show">
    <div data-hidden="${opts.patientShown ? 'yes' : 'no'}" id="appt">
      <input class="form-control patientSearch_lastName" id="ui-id-6_lastName" type="text">
      <input class="form-control patientSearch_firstName" id="ui-id-6_firstName" type="text">
      <input class="form-control patientSearch_dateOfBirth" id="ui-id-6_dateOfBirth" type="text">
      <input class="form-control patientSearch_zipCode" id="ui-id-6_zipCode" type="text">
      <select id="appointmentDuration"><option value="">Select</option></select>
    </div>
    <div data-hidden="${opts.patientShown ? 'no' : 'yes'}" id="pat">
      <select id="ui-id-8_title"><option value="">Select</option>${options('Mr', 'Mrs', 'Dr', 'Ms', 'Miss', 'Master', 'Father', 'Sister')}</select>
      <input id="ui-id-8_firstName" class="requiredField form-control" type="text">
      <input id="ui-id-8_middleInitial" class="form-control" type="text">
      <input id="ui-id-8_lastName" class="form-control" type="text">
      <select id="ui-id-8_suffix"><option value="">Select</option>${options('Jr.', 'Sr.', 'II', 'III', 'IV', 'V', 'VI', 'Esq.', 'CPA', 'DC', 'DDS', 'VM', 'JD', 'MD', 'PhD', 'DO')}</select>
      <input id="ui-id-8_nickName" class="form-control" type="text">
      <input id="ui-id-8_address1" class="form-control" type="text">
      <input id="ui-id-8_address2" class="form-control" type="text">
      <input id="ui-id-8_zipCode" class="form-control ui-autocomplete-input" type="text">
      <input id="ui-id-8_city" class="form-control" type="text">
      <input id="ui-id-8_state" class="form-control" type="text">
      <select id="ui-id-8_country"><option value="">Select</option>${options('United States', 'Canada')}</select>
      <input id="ui-id-8_primaryPhone" class="requiredField form-control" type="text">
      <select id="ui-id-8_primaryPhoneType">${options('Home', 'Work', 'Mobile')}</select>
      <input id="ui-id-8_email" class="form-control" type="text">
      <input id="ui-id-8_dateOfBirth" class="form-control requiredField hasDatepicker" type="text">
      <input type="radio" id="ui-id-8_sex" name="ui-id-8_sex" value="M" class="m">
      <input type="radio" id="ui-id-8_sex" name="ui-id-8_sex" value="F" class="f">
      <input id="ui-id-8_socialSecurityNumber" class="form-control ssn" type="text">
      <!-- The required (MU) lists, from the read-only capture of 2026-12-07: numeric option values, Eyefinity's wording. -->
      <select id="ui-id-8_referral"><option value="0">Select</option><option value="160">Doctor</option><option value="929">Friend</option><option value="90057">ZocDoc</option></select>
      <select id="ui-id-8_preferredLanguage"><option value="0">Select</option><option value="959">Declined to Specify</option><option value="440">English</option><option value="441">Spanish; Castilian</option></select>
      <select id="ui-id-8_race" multiple><option value="0">Select</option><option value="956">Declined to Specify</option><option value="431">Asian</option><option value="925">White</option></select>
      <!-- Communication Preferences (MU), from the read-only capture of 2026-12-07 (Patient Demographics page). -->
      <select id="ui-id-8_communicationPreference"><option value="0">Select</option><option value="2">Email</option><option value="1">Mail</option><option value="3">Phone</option></select>
      <select id="ui-id-8_ethnicity"><option value="0">Select</option><option value="958">Declined to Specify</option><option value="424">Hispanic Or Latino</option><option value="422">Not Hispanic Or Latino</option></select>
      <input id="ui-id-8_medicalRecordNumber" class="form-control" type="text">
      <input type="password" id="password">
      <button id="save">Save</button>
      <button id="cancel">Cancel</button>
    </div>
  </div>`;

const request: PendingRequest = {
  id: 'r1',
  patient: {
    firstName: 'Ann',
    lastName: 'Lee',
    email: 'ann@example.com',
    phone: '5551112222',
    dateOfBirth: '1990-01-05',
    address: { line1: '1 Main St', city: 'Austin', state: 'TX', zip: '78701' },
    details: {
      title: 'Dr', middleInitial: 'Q', suffix: 'Jr.', preferredName: 'Annie', addressLine2: 'Apt 4', birthSex: 'female', phoneType: 'work',
      referredBy: 'Friend', language: 'Spanish; Castilian', race: 'Asian', ethnicity: 'Hispanic Or Latino',
      preferredContact: 'phone',
    },
  },
  appointment: { type: 'Comprehensive Exam - New', provider: 'Bhuta, Priya', date: '2026-12-01', startTime: '09:00', endTime: '09:30' },
};

// jsdom has no layout: an element counts as shown unless it or an ancestor carries data-hidden="yes".
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return (this as HTMLElement).closest('[data-hidden="yes"]') ? null : document.body;
    },
  });
});

async function fill(r: PendingRequest = request) {
  const schema = captureSchema(document, config.formType);
  const { bound, missing, ambiguous } = bindSpecs(document, schema, config.fields);
  const req = buildRequest('cap', config.formType, {}, bound.keys());
  const plan = planWriteBack(req, bound, { captureId: 'cap', values: toPatientFormValues(r) });
  const applied = await applyWrites(document, plan.writes, { waitEnabledMs: 30 });
  return { missing, ambiguous, applied, status: (key: string) => applied.results.find((x) => x.key === key)?.status };
}
const val = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
const shown = (id: string) => (document.getElementById(id) as HTMLSelectElement).selectedOptions[0]?.text;
const sex = () => (document.querySelector('input[name="ui-id-8_sex"]:checked') as HTMLInputElement | null)?.value;

describe('new patient form (real form structure)', () => {
  it('is picked only while the patient form is shown, otherwise the appointment dialog is', () => {
    const url = 'https://pm.eyefinity.com/Appointments/Calendar';
    document.body.innerHTML = page({ patientShown: true });
    expect(detectForm(formRegistry, url, document)?.formType).toBe('newPatientForm');
    document.body.innerHTML = page({ patientShown: false });
    expect(detectForm(formRegistry, url, document)?.formType).toBe('newAppointmentForm');
  });

  it('fills every field it is given, binds each to exactly one element, and does not touch the hidden search boxes', async () => {
    document.body.innerHTML = page({ patientShown: true });
    const { missing, ambiguous } = await fill();

    expect(missing).toEqual([]);
    expect(ambiguous).toEqual([]);
    expect(val('ui-id-8_firstName')).toBe('Ann');
    expect(val('ui-id-8_middleInitial')).toBe('Q');
    expect(val('ui-id-8_lastName')).toBe('Lee');
    expect(shown('ui-id-8_title')).toBe('Dr');
    expect(shown('ui-id-8_suffix')).toBe('Jr.');
    expect(val('ui-id-8_nickName')).toBe('Annie');
    expect(val('ui-id-8_address1')).toBe('1 Main St');
    expect(val('ui-id-8_address2')).toBe('Apt 4');
    expect(val('ui-id-8_zipCode')).toBe('78701');
    expect(val('ui-id-8_city')).toBe('Austin');
    expect(val('ui-id-8_state')).toBe('TX');
    expect(val('ui-id-8_primaryPhone')).toBe('(555) 111-2222');
    expect(shown('ui-id-8_primaryPhoneType')).toBe('Work');
    expect(val('ui-id-8_email')).toBe('ann@example.com');
    expect(val('ui-id-8_dateOfBirth')).toBe('01/05/1990');
    expect(sex()).toBe('F');
    expect(shown('ui-id-8_referral')).toBe('Friend');
    expect(shown('ui-id-8_preferredLanguage')).toBe('Spanish; Castilian');
    expect([...(document.getElementById('ui-id-8_race') as HTMLSelectElement).selectedOptions].map((o) => o.text)).toEqual(['Asian']);
    expect(shown('ui-id-8_ethnicity')).toBe('Hispanic Or Latino');
    expect(shown('ui-id-8_communicationPreference')).toBe('Phone');

    for (const id of ['ui-id-6_lastName', 'ui-id-6_firstName', 'ui-id-6_dateOfBirth', 'ui-id-6_zipCode']) expect(val(id)).toBe('');
  });

  it('never fills SSN, MRN or the hidden password box', async () => {
    document.body.innerHTML = page({ patientShown: true });
    await fill();
    expect(val('ui-id-8_socialSecurityNumber')).toBe('');
    expect(val('ui-id-8_medicalRecordNumber')).toBe('');
    expect(val('password')).toBe('');
  });

  it('never presses Save or Cancel', async () => {
    document.body.innerHTML = page({ patientShown: true });
    const clicked: string[] = [];
    document.querySelectorAll('button').forEach((el) => el.addEventListener('click', () => clicked.push(el.id)));
    await fill();
    expect(clicked).toEqual([]);
  });

  it('never overwrites a name the operator already typed', async () => {
    document.body.innerHTML = page({ patientShown: true });
    (document.getElementById('ui-id-8_lastName') as HTMLInputElement).value = 'Smith';
    const { status } = await fill();
    expect(val('ui-id-8_lastName')).toBe('Smith');
    expect(status('newPatient.lastName')).toBe('kept');
  });

  it('replaces a default birth sex with the requested one, and undo puts it back', async () => {
    document.body.innerHTML = page({ patientShown: true });
    (document.querySelector('input.m') as HTMLInputElement).checked = true; // the form's default
    const { applied, status } = await fill();
    expect(status('newPatient.birthSex')).toBe('filled');
    expect(sex()).toBe('F');

    undoWrites(document, applied.undo, ['newPatient.birthSex']);
    expect(sex()).toBe('M');
  });

  it('refuses a suffix the dropdown does not offer instead of picking another', async () => {
    document.body.innerHTML = page({ patientShown: true });
    const { status } = await fill({ ...request, patient: { ...request.patient, details: { ...request.patient.details!, suffix: 'Esquire' } } });
    expect(status('newPatient.suffix')).toBe('invalid');
    expect(shown('ui-id-8_suffix')).toBe('Select');
  });

  it("refuses an older request's wording Eyefinity does not offer, and leaves those lists alone", async () => {
    document.body.innerHTML = page({ patientShown: true });
    const old = { ...request.patient.details!, referredBy: 'Dr. Smith', language: 'Other', race: 'Other', ethnicity: 'Hispanic or Latino' };
    const { status } = await fill({ ...request, patient: { ...request.patient, details: old } });
    for (const k of ['referredBy', 'language', 'race']) expect(status(`newPatient.${k}`)).toBe('invalid');
    expect(shown('ui-id-8_referral')).toBe('Select');
    expect(shown('ui-id-8_preferredLanguage')).toBe('Select');
    expect((document.getElementById('ui-id-8_race') as HTMLSelectElement).selectedOptions.length).toBe(0);
    // The same words in other capitals are the same answer (options match without regard to case).
    expect(status('newPatient.ethnicity')).toBe('filled');
    expect(shown('ui-id-8_ethnicity')).toBe('Hispanic Or Latino');
  });
});

describe('toPatientFormValues', () => {
  it('sends nothing for a patient the desk matched in Eyefinity (no details)', () => {
    const { details: _d, ...rest } = request.patient;
    expect(toPatientFormValues({ ...request, patient: { ...rest, existingPatientId: '123' } })).toEqual({});
  });

  it('leaves blank values out and still spells an older "Jr" request with a full stop', () => {
    const v = toPatientFormValues({ ...request, patient: { ...request.patient, details: { ...request.patient.details!, title: '', middleInitial: '', preferredName: '', suffix: 'III' } } });
    expect(v['newPatient.title']).toBeUndefined();
    expect(v['newPatient.middleInitial']).toBeUndefined();
    const old = toPatientFormValues({ ...request, patient: { ...request.patient, details: { ...request.patient.details!, suffix: 'Jr' } } });
    expect(old['newPatient.suffix']).toBe('Jr.');
    expect(v['newPatient.preferredName']).toBeUndefined();
    // A request made before these were asked has none of them: nothing is sent, so the operator picks them.
    const { referredBy: _r, language: _l, race: _x, ethnicity: _e, preferredContact: _p, ...before } = request.patient.details!;
    const none = toPatientFormValues({ ...request, patient: { ...request.patient, details: before } });
    for (const k of ['referredBy', 'language', 'preferredContact']) expect(none[`newPatient.${k}`]).toBeUndefined();
    // Race and ethnicity are never asked: Declined to Specify, also for a blank answer.
    const blank = toPatientFormValues({ ...request, patient: { ...request.patient, details: { ...before, race: ' ', ethnicity: '' } } });
    for (const v2 of [none, blank]) expect([v2['newPatient.race'], v2['newPatient.ethnicity']]).toEqual(['Declined to Specify', 'Declined to Specify']);
    expect(v['newPatient.suffix']).toBe('III');
    expect(toPatientFormValues(request)['newPatient.suffix']).toBe('Jr.');
  });

  it('formats the phone to the form mask and passes odd numbers through', () => {
    expect(toEhrPhone('5551112222')).toBe('(555) 111-2222');
    expect(toEhrPhone('+1 555 111 2222')).toBe('(555) 111-2222');
    expect(toEhrPhone('12345')).toBe('12345');
  });
});
